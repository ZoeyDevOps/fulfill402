import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createEvidenceLog } from "@fulfill402/contracts/evidence";
import { GRACEFUL_STOP, startService, type ServiceProcess } from "@fulfill402/runtime/testing";
import { parseCommand } from "../../src/cli.ts";
import { acquireLease, inspectLock } from "../../src/state.ts";

const MAIN = fileURLToPath(new URL("../../src/main.ts", import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "f402-buyer-"));
const evidence = createEvidenceLog("buyer-cli");
const running: ServiceProcess[] = [];
const RUN_ID = "11111111-1111-4111-8111-111111111111";
const tokenFile = join(scratch, "buyer_api_token");
writeFileSync(tokenFile, `f402_buyer_${"5c".repeat(32)}\n`, { mode: 0o600 });
let api: Server;
let apiUrl: string;

beforeAll(async () => {
  // A stand-in health endpoint, so status and the daemon have something to observe.
  api = createServer((_req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        service: "fulfill402-api",
        status: "ready",
        milestone: "M7",
        paymentMode: "simulated",
        paymentsLabel: "SIMULATED PAYMENTS",
        capabilities: { purchases: "simulated_admission", execution: "durable" },
        database: "ok",
        schema: { compatible: true, version: 3, queue: "compatible" },
        checkedAt: new Date().toISOString(),
      }),
    );
  });
  await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
  apiUrl = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
});

afterAll(async () => {
  evidence.flush();
  await Promise.all(running.map((service) => service.stop("SIGKILL")));
  await new Promise((resolve) => api.close(resolve));
  rmSync(scratch, { recursive: true, force: true, maxRetries: 10 });
});

/** Private like the Compose volume (0700): the buyer journal refuses a directory others can read. */
function stateDir(name: string): string {
  const dir = join(scratch, name);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  return dir;
}

/** Runs the CLI asynchronously: the stand-in API lives in this process and must keep answering. */
function cli(
  args: string[],
  dir: string,
  extra: Record<string, string> = {},
): Promise<{ code: number | null; output: string }> {
  const child = spawn(process.execPath, [MAIN, ...args], {
    env: { PATH: process.env["PATH"] ?? "", BUYER_STATE_DIR: dir, BUYER_API_BASE_URL: apiUrl, ...extra },
    stdio: ["ignore", "pipe", "pipe"],
    shell: false,
  });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  return new Promise((resolve) => child.on("close", (code) => resolve({ code, output })));
}

function daemon(dir: string): ServiceProcess {
  const service = startService(MAIN, { BUYER_STATE_DIR: dir, BUYER_API_BASE_URL: apiUrl }, ["daemon"]);
  running.push(service);
  return service;
}

function snapshot(dir: string): Record<string, string> {
  const journal = join(dir, "journal");
  return Object.fromEntries(readdirSync(journal).map((name) => [name, readFileSync(join(journal, name), "utf8")]));
}

describe("argument handling", () => {
  it("accepts only the fixed commands and never echoes arguments", async () => {
    expect(parseCommand(["status"])).toEqual({ command: "status" });
    expect(parseCommand(["--help"])).toEqual({ command: "help" });
    const token = `f402_buyer_${"9e".repeat(32)}`;
    for (const args of [
      [],
      ["pay"],
      ["status", "extra"],
      ["--token", token],
      [`--key=${token}`],
      [token],
      ["purchase", token],
    ]) {
      const parsed = parseCommand(args);
      expect("error" in parsed).toBe(true);
      const run = await cli(args, stateDir("args"));
      expect(run.code).toBe(2);
      expect(run.output).not.toContain(token);
      expect(run.output).toContain("Usage: buyer <command>");
    }
    expect((await cli(["--help"], stateDir("args"))).code).toBe(0);
    evidence.record("argument_handling", { rejectedArgumentSets: 7, exitCode: 2, argumentsEchoed: false });
  });

  it("refuses a signer and a non-loopback API in simulated mode", async () => {
    const key = `0x${"4f".repeat(32)}`;
    const signer = await cli(["status"], stateDir("config"), { BUYER_PRIVATE_KEY: key });
    expect(signer.code).toBe(1);
    expect(signer.output).toContain("signer_not_allowed");
    expect(signer.output).not.toContain(key);
    const remote = await cli(["status"], stateDir("config"), { BUYER_API_BASE_URL: "https://attacker.invalid" });
    expect(remote.code).toBe(1);
    expect(remote.output).toContain("invalid_config");
    expect(remote.output).not.toContain("attacker.invalid");
    expect((await cli(["status"], stateDir("config"), { PAYMENTS_MODE: "mainnet" })).output).toContain(
      "unsupported_profile",
    );
  });
});

describe("headless CLI and daemon", () => {
  it("refuses a purchase without a run, names the command that creates one, and leaves the journal untouched", async () => {
    const dir = stateDir("headless");
    mkdirSync(join(dir, "journal"), { mode: 0o700 });
    writeFileSync(join(dir, "journal", "sentinel.json"), '{"sentinel":true}\n');
    const before = snapshot(dir);
    const run = await cli(["purchase"], dir, { BUYER_API_TOKEN_FILE: tokenFile });
    expect(run.code).toBe(2);
    expect(run.output).toContain("pnpm lab:run");
    expect(snapshot(dir)).toEqual(before);
    const status = await cli(["status"], dir);
    expect(status.code).toBe(0);
    expect(status.output).toContain("SIMULATED PAYMENTS");
    expect(status.output.split("\n")).toContain(
      "Purchases: simulated admission; report execution is durable and published",
    );
    expect(status.output).not.toContain("not implemented");
    expect(status.output.split("\n")).toContain("Fulfill402 buyer (M7)");
    expect(status.output).toContain("Buyer daemon: not running");
    expect(status.output).toContain("Buyer lock: free");
    expect(status.output).toContain("Journal entries: 1");
    expect(status.output).toContain("API: ready");
    expect((await cli(["status"], dir, { BUYER_API_BASE_URL: "http://127.0.0.1:1" })).output).toContain(
      "API: unreachable",
    );
    evidence.record("headless_purchase", {
      exitCodeWithoutRun: 2,
      journalUnchanged: true,
      statusShowsDaemon: "not running",
    });
  });

  it("excludes the CLI and a second daemon while a daemon holds the lock", async () => {
    const dir = stateDir("daemon");
    mkdirSync(join(dir, "journal"), { mode: 0o700 });
    writeFileSync(join(dir, "journal", "sentinel.json"), '{"sentinel":true}\n');
    const before = snapshot(dir);

    const first = daemon(dir);
    await first.waitForEvent("buyer_daemon_idle");
    expect(first.logs().find((line) => line["event"] === "api_observed")).toMatchObject({ api: "ready" });
    expect((await cli(["healthcheck"], dir)).code).toBe(0);
    const running = await cli(["status"], dir);
    expect(running.output).toContain("Buyer daemon: running");
    expect(running.output).toContain("Buyer lock: held by the daemon");
    const blocked = await cli(["purchase", "--run", RUN_ID], dir, { BUYER_API_TOKEN_FILE: tokenFile });
    expect(blocked.code).toBe(4);
    expect(blocked.output).toContain("two buyers must never run at once");
    const second = daemon(dir);
    expect((await second.exited).code).toBe(4);
    await first.stop();
    expect(snapshot(dir)).toEqual(before);
    evidence.record("daemon_exclusion", { cliBlockedExitCode: 4, secondDaemonExitCode: 4, journalUnchanged: true });
  });

  it.skipIf(!GRACEFUL_STOP)("releases the lock when the daemon stops and keeps state across restarts", async () => {
    const dir = stateDir("restart");
    mkdirSync(join(dir, "journal"), { mode: 0o700 });
    writeFileSync(join(dir, "journal", "sentinel.json"), '{"sentinel":true}\n');
    const before = snapshot(dir);

    const first = daemon(dir);
    await first.waitForEvent("buyer_daemon_idle");
    expect((await first.stop()).code).toBe(0);
    expect(inspectLock(dir).state).toBe("absent");
    expect((await cli(["healthcheck"], dir)).code).toBe(1);

    const restarted = daemon(dir);
    await restarted.waitForEvent("buyer_daemon_idle");
    expect(restarted.logs().find((line) => line["event"] === "buyer_daemon_idle")).toMatchObject({ journalEntries: 1 });
    expect((await restarted.stop()).code).toBe(0);
    expect(snapshot(dir)).toEqual(before);
    evidence.record("daemon_restart", {
      lockReleasedOnStop: true,
      healthcheckAfterStop: 1,
      journalRetainedAcrossRestart: true,
    });
  });

  it("refuses to start a daemon while another holder, such as the CLI, has the lock", async () => {
    const dir = stateDir("held");
    mkdirSync(join(dir, "journal"), { recursive: true, mode: 0o700 });
    const held = acquireLease(dir, "cli");
    const blocked = daemon(dir);
    expect((await blocked.exited).code).toBe(4);
    expect((await cli(["status"], dir)).output).toContain("Buyer lock: held by the cli");
    held.release();
    // A CLI purchase takes and releases the lock even when the API refuses it (this stand-in has no order route).
    const refused = await cli(["purchase", "--run", RUN_ID], dir, { BUYER_API_TOKEN_FILE: tokenFile });
    expect(refused.code).toBe(1);
    expect(refused.output).not.toContain("5c5c5c");
    expect(inspectLock(dir).state).toBe("absent");
    const started = daemon(dir);
    await started.waitForEvent("buyer_daemon_idle");
    const stopped = await started.stop();
    if (GRACEFUL_STOP) expect(stopped.code).toBe(0);
  });
});
