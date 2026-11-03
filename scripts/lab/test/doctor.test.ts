import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { formatChecks, runDoctor, type DoctorDeps } from "../lib/doctor.ts";
import { labPaths } from "../lib/paths.ts";
import type { RunResult, Runner } from "../lib/run.ts";

const INIT = fileURLToPath(new URL("../init.ts", import.meta.url));
const DOCTOR = fileURLToPath(new URL("../doctor.ts", import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "f402-doctor-"));
const local = join(scratch, "local");
// A fixed dummy value standing in for a credential that a tool might print in an error.
const LEAK = `postgres://fulfill402_app:${"ab12".repeat(8)}@postgres:5432/fulfill402`;

beforeAll(async () => {
  const child = spawn(process.execPath, [INIT], { env: { PATH: process.env["PATH"] ?? "", F402_LOCAL_DIR: local }, stdio: "ignore" });
  await new Promise(resolve => child.on("close", resolve));
});

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function fakeRunner(responses: Record<string, Partial<RunResult>>): Runner {
  return async (_command, args) => {
    const key = Object.keys(responses).find(prefix => args.join(" ").includes(prefix));
    return { code: 0, stdout: "", stderr: "", ...(key ? responses[key] : {}) };
  };
}

function deps(overrides: Partial<DoctorDeps> = {}): DoctorDeps {
  return {
    paths: labPaths({ F402_LOCAL_DIR: local }),
    run: fakeRunner({
      "version --format": { stdout: "29.8.2\n" },
      "compose version --short": { stdout: "5.6.0\n" },
      "volume ls": { stdout: "fulfill402_pgdata\nfulfill402_buyer-state\n" },
    }),
    nodeVersion: "v24.22.0",
    userAgent: "pnpm/12.14.0 npm/? node/v24.22.0 linux x64",
    portFree: async () => true,
    env: {},
    ...overrides,
  };
}

const status = (checks: Awaited<ReturnType<typeof runDoctor>>, id: string) => checks.find(check => check.id === id)?.status;

describe("lab:doctor checks", () => {
  it("passes a complete environment", async () => {
    const checks = await runDoctor(deps());
    expect(checks.filter(check => check.status === "fail")).toEqual([]);
    expect(formatChecks(checks)).toContain("retained volumes: fulfill402_pgdata, fulfill402_buyer-state");
  });

  it("reports wrong runtimes", async () => {
    expect(status(await runDoctor(deps({ nodeVersion: "v22.22.0" })), "node")).toBe("fail");
    expect(status(await runDoctor(deps({ nodeVersion: "v25.0.0" })), "node")).toBe("fail");
    expect(status(await runDoctor(deps({ userAgent: "pnpm/9.0.0 npm/?" })), "pnpm")).toBe("fail");
    expect(status(await runDoctor(deps({ userAgent: undefined })), "pnpm")).toBe("warn");
  });

  it("names Docker problems with fixed messages and never repeats tool output", async () => {
    const missing = await runDoctor(deps({ run: fakeRunner({ "version --format": { code: null, failure: "not_found", stderr: LEAK } }) }));
    expect(missing.find(check => check.id === "docker")?.message).toContain("Docker CLI not found");
    const down = await runDoctor(deps({ run: fakeRunner({ "version --format": { code: 1, stderr: `Cannot connect: ${LEAK}`, stdout: LEAK } }) }));
    expect(down.find(check => check.id === "docker")?.message).toContain("Docker daemon is not reachable");
    // Compose and the port need only the CLI and the host; volumes need the daemon.
    expect(status(down, "compose")).toBe("fail");
    expect(status(down, "port")).toBe("ok");
    expect(status(down, "volumes")).toBe("skip");
    expect(status(missing, "compose")).toBe("skip");
    const odd = await runDoctor(deps({ run: fakeRunner({ "version --format": { stdout: LEAK }, "compose version --short": { stdout: LEAK }, "volume ls": { stdout: `${LEAK}\n` } }) }));
    for (const checks of [missing, down, odd]) expect(formatChecks(checks)).not.toContain(LEAK);
    expect(status(odd, "compose")).toBe("fail");
  });

  it("distinguishes the lab's own port use from a conflict", async () => {
    const ours = await runDoctor(deps({ portFree: async () => false, run: fakeRunner({ "version --format": { stdout: "29.8.2" }, "compose version --short": { stdout: "5.6.0" }, "ps --status running": { stdout: "postgres\napi\nworker\n" } }) }));
    expect(ours.find(check => check.id === "port")).toMatchObject({ status: "ok" });
    const conflict = await runDoctor(deps({ portFree: async () => false, run: fakeRunner({ "version --format": { stdout: "29.8.2" }, "compose version --short": { stdout: "5.6.0" }, "ps --status running": { stdout: "" } }) }));
    expect(conflict.find(check => check.id === "port")).toMatchObject({ status: "fail" });
  });

  it("refuses an unsupported profile and missing settings", async () => {
    const other = join(scratch, "other");
    const child = spawn(process.execPath, [INIT], { env: { PATH: process.env["PATH"] ?? "", F402_LOCAL_DIR: other }, stdio: "ignore" });
    await new Promise(resolve => child.on("close", resolve));
    writeFileSync(join(other, "lab", "compose.env"), "F402_HOST_PORT=3402\nPAYMENTS_MODE=base-sepolia\n");
    const checks = await runDoctor(deps({ paths: labPaths({ F402_LOCAL_DIR: other }) }));
    expect(checks.find(check => check.id === "profile")).toMatchObject({ status: "fail" });
    const empty = await runDoctor(deps({ paths: labPaths({ F402_LOCAL_DIR: join(scratch, "nothing") }) }));
    expect(empty.find(check => check.id === "lab-files")).toMatchObject({ status: "fail", message: "local settings or credentials are missing or malformed; run pnpm lab:init" });
  });

  it("checks the real loopback port", async () => {
    const server = createServer();
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const { portFreeOnLoopback } = await import("../lib/doctor.ts");
    const port = (server.address() as { port: number }).port;
    expect(await portFreeOnLoopback(port)).toBe(false);
    await new Promise(resolve => server.close(resolve));
    expect(await portFreeOnLoopback(port)).toBe(true);
  });

  it("runs end to end in this environment and exits non-zero on any failure", async () => {
    const child = spawn(process.execPath, [DOCTOR], { env: { ...process.env, F402_LOCAL_DIR: local }, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", chunk => (output += chunk));
    const code = await new Promise<number | null>(resolve => child.on("close", resolve));
    expect(output).toContain("Fulfill402 lab doctor");
    expect(output).toMatch(/node\s+Node\.js v24\./);
    expect(code).toBe(output.includes("  fail") ? 1 : 0);
  });
});
