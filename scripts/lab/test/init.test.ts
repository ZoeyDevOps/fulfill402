import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { SECRET_SPECS } from "../lib/files.ts";

const INIT = fileURLToPath(new URL("../init.ts", import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "f402-init-"));

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function init(local: string, args: string[] = []): Promise<{ code: number | null; output: string }> {
  const child = spawn(process.execPath, [INIT, ...args], { env: { PATH: process.env["PATH"] ?? "", F402_LOCAL_DIR: local }, stdio: ["ignore", "pipe", "pipe"], shell: false });
  let output = "";
  child.stdout.on("data", chunk => (output += chunk));
  child.stderr.on("data", chunk => (output += chunk));
  return new Promise(resolve => child.on("close", code => resolve({ code, output })));
}

function tree(dir: string): Record<string, string> {
  const entries: Record<string, string> = {};
  const walk = (current: string, prefix: string) => {
    for (const name of readdirSync(current)) {
      const path = join(current, name);
      if (statSync(path).isDirectory()) walk(path, `${prefix}${name}/`);
      else entries[`${prefix}${name}`] = readFileSync(path, "utf8");
    }
  };
  walk(dir, "");
  return entries;
}

describe("lab:init", () => {
  it("creates OS-random credentials and settings once, then keeps them byte for byte", async () => {
    const local = join(scratch, "fresh");
    const first = await init(local);
    expect(first.code).toBe(0);
    const created = tree(local);
    const values = SECRET_SPECS.map(spec => created[`lab/secrets/${spec.name}`]!.trim());
    for (const [index, spec] of SECRET_SPECS.entries()) {
      expect(values[index]).toMatch(spec.pattern);
      expect(first.output).not.toContain(values[index]!);
    }
    expect(new Set(values).size).toBe(values.length);
    expect(created["lab/compose.env"]).toContain("PAYMENTS_MODE=simulated");
    if (process.platform !== "win32") {
      for (const dir of ["", "lab", "lab/secrets", "buyer"]) expect(statSync(join(local, dir)).mode & 0o777).toBe(0o700);
      for (const spec of SECRET_SPECS) {
        expect(statSync(join(local, "lab", "secrets", spec.name)).mode & 0o777).toBe(spec.mountedInContainers ? 0o644 : 0o600);
      }
      expect(statSync(join(local, "lab", "compose.env")).mode & 0o777).toBe(0o600);
    }

    const second = await init(local);
    expect(second.code).toBe(0);
    expect(second.output).not.toContain("created");
    expect(tree(local)).toEqual(created);

    const other = await init(join(scratch, "other"));
    expect(other.code).toBe(0);
    const otherValues = SECRET_SPECS.map(spec => readFileSync(join(scratch, "other", "lab", "secrets", spec.name), "utf8").trim());
    expect(otherValues.some((value, index) => value === values[index])).toBe(false);
  });

  it("never touches an existing buyer journal or a customized credential", async () => {
    const local = join(scratch, "existing");
    mkdirSync(join(local, "buyer", "journal"), { recursive: true });
    writeFileSync(join(local, "buyer", "journal", "intent-0001.json"), '{"sentinel":"journal entry"}\n');
    mkdirSync(join(local, "lab", "secrets"), { recursive: true });
    const custom = "f".repeat(64);
    writeFileSync(join(local, "lab", "secrets", "db_runtime_password"), `${custom}\n`);
    const result = await init(local);
    expect(result.code).toBe(0);
    expect(readFileSync(join(local, "buyer", "journal", "intent-0001.json"), "utf8")).toBe('{"sentinel":"journal entry"}\n');
    expect(readFileSync(join(local, "lab", "secrets", "db_runtime_password"), "utf8")).toBe(`${custom}\n`);
    expect(result.output).toMatch(/kept\s+\S*db_runtime_password/);
    expect(result.output).not.toContain(custom);
  });

  it("reports a malformed credential without replacing or printing it", async () => {
    const local = join(scratch, "malformed");
    mkdirSync(join(local, "lab", "secrets"), { recursive: true });
    writeFileSync(join(local, "lab", "secrets", "buyer_api_token"), "not-a-token-but-maybe-secret\n");
    const result = await init(local);
    expect(result.code).toBe(1);
    expect(result.output).toContain("buyer_api_token exists but is not in the expected format");
    expect(result.output).not.toContain("not-a-token-but-maybe-secret");
    expect(readFileSync(join(local, "lab", "secrets", "buyer_api_token"), "utf8")).toBe("not-a-token-but-maybe-secret\n");
  });

  it("refuses a non-simulated profile in existing settings without rewriting them", async () => {
    const local = join(scratch, "profile");
    mkdirSync(join(local, "lab"), { recursive: true });
    writeFileSync(join(local, "lab", "compose.env"), "F402_HOST_PORT=3402\nPAYMENTS_MODE=base\n");
    const result = await init(local);
    expect(result.code).toBe(1);
    expect(result.output).toContain("mainnet and other networks are not supported");
    expect(readFileSync(join(local, "lab", "compose.env"), "utf8")).toBe("F402_HOST_PORT=3402\nPAYMENTS_MODE=base\n");
  });

  it("produces one consistent set of files when two inits race", async () => {
    const local = join(scratch, "race");
    const results = await Promise.all([init(local), init(local), init(local)]);
    expect(results.map(result => result.code)).toEqual([0, 0, 0]);
    const files = tree(local);
    for (const spec of SECRET_SPECS) expect(files[`lab/secrets/${spec.name}`]!.trim()).toMatch(spec.pattern);
    expect(Object.keys(files).some(name => name.endsWith(".tmp"))).toBe(false);
  });

  it("rejects unexpected arguments without echoing them", async () => {
    const result = await init(join(scratch, "args"), ["--force", "f402_buyer_secretvalue"]);
    expect(result.code).toBe(2);
    expect(result.output).not.toContain("f402_buyer_secretvalue");
  });
});
