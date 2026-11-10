import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { afterAll, describe, expect, it } from "vitest";
import { validateTrace } from "@fulfill402/contracts";
import { createEvidenceLog } from "@fulfill402/contracts/evidence";

/**
 * M6b item 3: inspects the built static replay for the live control chunk (ADR-059), live API defaults,
 * database clients, seeded secrets and credential-shaped values, and re-validates every shipped trace.
 */
const configFile = fileURLToPath(new URL("../../replay/vite.config.ts", import.meta.url));
const outDir = mkdtempSync(join(tmpdir(), "f402-replay-build-"));
const evidence = createEvidenceLog("replay-bundle");

// Fixed dummy values shaped like lab secrets; none is a real credential.
const SEEDED = {
  VITE_BUYER_TOKEN: `f402_buyer_${"7c".repeat(32)}`,
  VITE_OPERATOR_SESSION: `f402_session_${"8d".repeat(32)}`,
  F402_PUBLIC_UI_LEAK: "seeded-replay-public-prefix-91",
  DATABASE_URL: `postgres://seeded:${"9e".repeat(12)}@db.invalid/app`,
  BUYER_PRIVATE_KEY: `0x${"4f".repeat(32)}`,
  BASE_SEPOLIA_RPC_URL: "https://rpc.invalid/seeded-replay-key-0123456789",
};
const FORBIDDEN_TEXT = ["sendControl", "/api/", "LAB_CONTROLS", "VITE_", "F402_PUBLIC_UI_", "DATABASE_URL", "postgres://", "pg-protocol", "SCRAM-SHA-256", "127.0.0.1", "localhost"];
const CREDENTIAL_SHAPES = [/f402_[a-z]+_[0-9a-f]{16,}/, /0x[0-9a-fA-F]{64}/, /Bearer [A-Za-z0-9._-]{8,}/];
// Identifier hosts carried as string constants, never fetched: React error-decoder docs, the SVG/MathML/XML
// namespaces, and the JSON Schema dialect ids of the validator library the trace check uses.
const DOCUMENTATION_HOSTS = new Set(["react.dev", "www.w3.org", "json-schema.org"]);
const SENSITIVE_KEYS = new Set(["signature", "privateKey", "authorization", "cookie", "token", "password", "bootstrapCode", "rpcUrl"]);

afterAll(() => {
  evidence.flush();
  rmSync(outDir, { recursive: true, force: true });
});

function files(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

function keysOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(keysOf);
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, inner]) => [key, ...keysOf(inner)]);
}

describe("M6b static replay bundle", () => {
  it("the replay bundle has no live control chunk, live defaults, database client or secret and ships only valid traces", async () => {
    const saved = { ...process.env };
    // Vitest runs with NODE_ENV=test, which would make Vite emit the development React build; inspect what ships.
    Object.assign(process.env, SEEDED, { NODE_ENV: "production" });
    try {
      await build({ configFile, logLevel: "silent", build: { outDir, emptyOutDir: true } });
    } finally {
      for (const key of Object.keys(SEEDED)) delete process.env[key];
      Object.assign(process.env, saved);
    }
    const built = files(outDir).map(path => relative(outDir, path).replaceAll("\\", "/")).sort();
    const read = (name: string) => readFileSync(join(outDir, name), "utf8");
    const scripts = built.filter(name => name.endsWith(".js"));
    expect(scripts.length).toBeGreaterThan(0);
    for (const name of built) expect(name).toMatch(/^(?:index\.html|assets\/[A-Za-z0-9._-]+\.(?:js|css)|traces\/[A-Za-z0-9-]{1,40}\.json)$/);
    expect(built.some(name => name.includes("lab-controls"))).toBe(false);
    expect(built.some(name => name.endsWith(".map"))).toBe(false);

    for (const name of built) {
      const text = read(name);
      for (const needle of FORBIDDEN_TEXT) expect(text.includes(needle), `${name} contains ${needle}`).toBe(false);
      for (const value of Object.values(SEEDED)) expect(text.includes(value), `${name} contains a seeded value`).toBe(false);
      for (const shape of CREDENTIAL_SHAPES) expect(shape.test(text), `${name} matches ${String(shape)}`).toBe(false);
    }
    const script = scripts.map(read).join("\n");
    const hosts = new Set([...script.matchAll(/https?:\/\/([A-Za-z0-9.-]+)/g)].map(match => match[1]!));
    for (const host of hosts) expect(DOCUMENTATION_HOSTS.has(host), `unexpected host ${host}`).toBe(true);
    expect(script).toContain("Recorded run — read only");

    const html = read("index.html");
    const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1];
    expect(csp).toBeDefined();
    expect(csp!.split(";").map(part => part.trim())).toEqual(expect.arrayContaining(["default-src 'self'", "connect-src 'self'", "script-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'none'"]));
    const references = [...html.matchAll(/\s(?:src|href)="([^"]*)"/g)].map(match => match[1]!);
    expect(references.length).toBeGreaterThan(0);
    for (const reference of references) expect(reference).toMatch(/^\.\/assets\/[A-Za-z0-9._-]+\.(?:js|css)$/);

    const manifest = JSON.parse(read("traces/index.json")) as { schemaVersion: string; scenarios: { id: string; file: string; runId: string }[] };
    expect(manifest.schemaVersion).toBe("fulfill402.replay-manifest.v1");
    expect(manifest.scenarios).toHaveLength(5);
    expect(built.filter(name => name.startsWith("traces/")).sort()).toEqual(["traces/index.json", ...manifest.scenarios.map(item => item.file)].sort());
    let events = 0;
    for (const scenario of manifest.scenarios) {
      const text = read(scenario.file);
      const parsed: unknown = JSON.parse(text);
      const check = validateTrace(parsed, { text, runId: scenario.runId });
      expect(check.ok, `${scenario.id}: ${check.ok ? "" : `${check.reason} at ${check.at}`}`).toBe(true);
      if (check.ok) events += check.trace.eventCount;
      expect(keysOf(parsed).filter(key => SENSITIVE_KEYS.has(key))).toEqual([]);
    }
    evidence.record("replay_bundle_scan", {
      files: built.length, scripts: scripts.length, sourceMaps: 0, labControlChunks: 0, seededValues: Object.keys(SEEDED).length, foundInAssets: 0,
      externalHosts: [...hosts].sort(), traces: manifest.scenarios.length, tracesValid: manifest.scenarios.length, events,
    });
  });
});
