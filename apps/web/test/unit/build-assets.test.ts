import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { afterAll, describe, expect, it } from "vitest";
import { createEvidenceLog } from "@fulfill402/contracts/evidence";

const root = fileURLToPath(new URL("../../", import.meta.url));
const outDir = mkdtempSync(join(tmpdir(), "f402-web-build-"));
const evidence = createEvidenceLog("web-assets");

// Fixed dummy values shaped like lab secrets; none is a real credential.
const SEEDED = {
  VITE_BUYER_TOKEN: `f402_buyer_${"5a".repeat(32)}`,
  VITE_DB_PASSWORD: "seeded-db-password-0123456789abcdef",
  F402_PUBLIC_UI_LEAK: "seeded-public-prefix-value-77",
  BUYER_PRIVATE_KEY: `0x${"6b".repeat(32)}`,
  DB_PASSWORD_FILE: "/run/secrets/seeded_runtime_password",
};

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

describe("built dashboard assets", () => {
  it("contain no environment values even when secrets are present at build time", async () => {
    const saved = { ...process.env };
    Object.assign(process.env, SEEDED);
    try {
      await build({ root, logLevel: "silent", build: { outDir, emptyOutDir: true } });
    } finally {
      for (const key of Object.keys(SEEDED)) delete process.env[key];
      Object.assign(process.env, saved);
    }
    const built = files(outDir);
    expect(built.some(path => path.endsWith(".js"))).toBe(true);
    const text = built.map(path => readFileSync(path, "utf8")).join("\n");
    for (const value of Object.values(SEEDED)) expect(text).not.toContain(value);
    expect(text).not.toMatch(/VITE_|F402_PUBLIC_UI_|DATABASE_URL|postgres:\/\//);
    expect(text).toContain("SIMULATED PAYMENTS");
    expect(built.some(path => path.endsWith(".map"))).toBe(false);

    const source = files(join(root, "src")).map(path => readFileSync(path, "utf8")).join("\n");
    expect(source).not.toContain("import.meta.env");
    evidence.record("seeded_secret_scan", { seededValues: Object.keys(SEEDED).length, foundInAssets: 0, sourceMaps: 0, labelPresent: true });
  });
});
