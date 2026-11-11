import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DATASET_SHA256, validateTrace } from "@fulfill402/contracts";
import { createPool, createRun, withRunTransaction } from "@fulfill402/db";
import { createMigratedTestDatabase, type TestDatabase } from "@fulfill402/db/testing";
import { createSimulatedAdapter } from "@fulfill402/payments";
import { createLogger, REPO_ROOT } from "@fulfill402/runtime";
import { createApp } from "../../src/app.ts";
import { createAuth } from "../../src/auth.ts";

/**
 * M6b item 1: the pnpm trace:export CLI run as a real subprocess against the loopback API of the
 * integration harness, with temporary local settings under F402_LOCAL_DIR. Proves the success path
 * (authenticate, write, revoke), that the written bytes pass trace:validate, and that a refused login
 * or an unknown run writes nothing and leaves no operator session.
 */
const EXPORT_CLI = join(REPO_ROOT, "scripts/lab/trace-export.ts");
const VALIDATE_CLI = join(REPO_ROOT, "packages/contracts/src/cli/trace-validate.ts");
const BOOTSTRAP_CODE = "4b".repeat(16);
/** Well-formed (32 lowercase hex), so the CLI reaches the API and is refused there rather than at home. */
const WRONG_CODE = "5c".repeat(16);
const buyerToken = `f402_buyer_${"3a".repeat(32)}`;
const ORDER_ID = "c4a1d2e3-0000-4000-8000-000000000001";
const UNKNOWN_RUN = "00000000-0000-4000-8000-000000000000";

let db: TestDatabase | undefined;
let pool: ReturnType<typeof createPool> | undefined;
let server: Server | undefined;
let base: string;
let port: number;
let auth: Awaited<ReturnType<typeof createAuth>>;
let runId: string;
/** TCP connections the loopback API accepted during the test: zero proves a CLI failed before any request. */
let connections = 0;
/** Every directory this test created, removed after it, so nothing survives under the OS temp root. */
const temporaryDirs: string[] = [];

function temporary(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temporaryDirs.push(dir);
  return dir;
}

/** The loopback port probe; a file-local copy, since importing another test file would run its hooks. */
async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, "127.0.0.1", resolve));
  const chosen = (probe.address() as { port: number }).port;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  return chosen;
}

/** The lab's own on-disk input: compose.env names the port, secrets/ holds the operator code. */
function localSettings(code: string): string {
  const dir = temporary("f402-m6b-cli-");
  mkdirSync(join(dir, "lab", "secrets"), { recursive: true });
  writeFileSync(join(dir, "lab", "compose.env"), `F402_HOST_PORT=${String(port)}\nPAYMENTS_MODE=simulated\n`);
  writeFileSync(join(dir, "lab", "secrets", "operator_bootstrap_code"), `${code}\n`);
  return dir;
}

interface CliResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Runs one lab CLI as a separate process. It must be asynchronous: the API this CLI talks to is served
 * by this very process, so a synchronous spawn would deadlock the event loop instead of answering.
 */
async function runNode(script: string, args: readonly string[], localDir: string): Promise<CliResult> {
  return await new Promise<CliResult>((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], {
      cwd: REPO_ROOT, env: { ...process.env, F402_LOCAL_DIR: localDir }, stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`the CLI ${script} did not exit within 60 s`));
    }, 60_000);
    child.stdout!.setEncoding("utf8");
    child.stderr!.setEncoding("utf8");
    child.stdout!.on("data", (chunk: string) => { stdout += chunk; });
    child.stderr!.on("data", (chunk: string) => { stderr += chunk; });
    child.once("error", error => { clearTimeout(timer); reject(error); });
    child.once("close", code => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}

/** The operator sessions the database holds: the only durable trace a login leaves behind. */
async function operatorSessions(): Promise<number> {
  if (!db) throw new Error("test database was not created");
  const client = new pg.Client({ ...db.admin, application_name: "m6b-cli-sessions" });
  await client.connect();
  try {
    const { rows } = await client.query<{ n: number }>("SELECT count(*)::int AS n FROM app.local_sessions WHERE role = 'operator'");
    return rows[0]!.n;
  } finally {
    await client.end();
  }
}

beforeEach(async () => {
  db = undefined;
  pool = undefined;
  server = undefined;
  db = await createMigratedTestDatabase();
  pool = createPool(db.runtime, { applicationName: "m6b-trace-export-cli", max: 6 });
  port = await freePort();
  base = `http://127.0.0.1:${String(port)}`;
  auth = await createAuth(pool, { publicOrigin: base, buyerToken, operatorBootstrapCode: BOOTSTRAP_CODE });
  const dist = temporary("f402-m6b-cli-dist-");
  writeFileSync(join(dist, "index.html"), "<!doctype html><title>trace export CLI tests</title>\n");
  const app = createApp({ health: async () => { throw new Error("not used"); }, webDistDir: dist,
    logger: createLogger("m6b-trace-export-cli", "error"),
    purchase: { pool, adapter: createSimulatedAdapter(pool), auth, publicOrigin: base } });
  connections = 0;
  server = app.listen(port, "127.0.0.1");
  server.on("connection", () => { connections += 1; });
  await new Promise<void>(resolve => server!.once("listening", resolve));
  runId = (await createRun(pool, { paymentMode: "simulated", fixtureHash: DATASET_SHA256 })).runId;
  // Two committed events on top of run.started, so the export carries exactly three.
  await withRunTransaction(pool, runId, tx => tx.appendEvent({ eventType: "order.admitted", entityType: "order", entityId: ORDER_ID,
    actor: "api", data: { paymentState: "SETTLED", executionState: "QUEUED", generation: 1 } }));
  await withRunTransaction(pool, runId, tx => tx.appendEvent({ eventType: "result.published", entityType: "result", entityId: ORDER_ID,
    actor: "worker", data: { generation: 1, byteLength: 812 } }));
});

afterEach(async () => {
  try {
    if (server) {
      const activeServer = server;
      activeServer.closeAllConnections();
      await new Promise<void>(resolve => activeServer.close(() => resolve()));
    }
  } finally {
    try {
      await pool?.end();
    } finally {
      try {
        await db?.drop();
      } finally {
        for (const dir of temporaryDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
      }
    }
  }
});

describe("M6b trace:export CLI", () => {
  it("writes the run trace to the default .local/traces path, the bytes pass trace:validate, and the session is revoked", async () => {
    const dir = localSettings(BOOTSTRAP_CODE);
    expect(await operatorSessions()).toBe(0);

    const exported = await runNode(EXPORT_CLI, [runId], dir);
    expect(exported.stderr).toBe("");
    expect(exported.code).toBe(0);
    expect(exported.stdout.startsWith(`Exported 3 events of run ${runId} to `)).toBe(true);

    const target = join(dir, "traces", `${runId}.trace.json`);
    expect(existsSync(target)).toBe(true);
    expect(existsSync(`${target}.partial`)).toBe(false);

    const text = readFileSync(target, "utf8");
    expect(validateTrace(JSON.parse(text), { runId, text }).ok).toBe(true);

    const validated = await runNode(VALIDATE_CLI, [target, "--run", runId], dir);
    expect(validated.stderr).toBe("");
    expect(validated.code).toBe(0);
    expect(validated.stdout).toBe(`trace:validate: valid fulfill402.trace.v1 run ${runId} (simulated, ACTIVE), 3 events, seq 1..3\n`);

    // The CLI opened a session to export and revoked it again before exiting.
    expect(await operatorSessions()).toBe(0);
    for (const stream of [exported.stdout, exported.stderr, validated.stdout, validated.stderr]) {
      expect(stream.includes(BOOTSTRAP_CODE)).toBe(false);
      expect(stream.includes("f402_session")).toBe(false);
    }
  });

  it("an unknown run revokes the session it opened and writes nothing", async () => {
    const dir = localSettings(BOOTSTRAP_CODE);
    const out = join(dir, "unknown.trace.json");
    expect(await operatorSessions()).toBe(0);

    const result = await runNode(EXPORT_CLI, [UNKNOWN_RUN, "--out", out], dir);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    // Only reachable after a successful login, so the session below really was opened and revoked.
    expect(result.stderr).toBe("trace:export: no such run\n");
    expect(existsSync(out)).toBe(false);
    expect(existsSync(`${out}.partial`)).toBe(false);
    expect(await operatorSessions()).toBe(0);
  });

  it("an authentication failure writes no file and leaves no session", async () => {
    const dir = localSettings(WRONG_CODE);
    const out = join(dir, "refused.trace.json");
    const result = await runNode(EXPORT_CLI, [runId, "--out", out], dir);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("trace:export: the API refused the operator bootstrap code\n");
    expect(result.stderr.includes(WRONG_CODE)).toBe(false);
    // Refused by the API, not by a local check: the CLI did connect.
    expect(connections).toBeGreaterThan(0);
    expect(existsSync(out)).toBe(false);
    expect(existsSync(`${out}.partial`)).toBe(false);
    expect(existsSync(join(dir, "traces"))).toBe(false);
    expect(await operatorSessions()).toBe(0);
  });

  it("missing local settings fail before any request", async () => {
    const dir = temporary("f402-m6b-cli-empty-");
    const result = await runNode(EXPORT_CLI, [runId], dir);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("trace:export: local settings are missing; run pnpm lab:init first\n");
    expect(connections).toBe(0);
    expect(await operatorSessions()).toBe(0);
  });
});
