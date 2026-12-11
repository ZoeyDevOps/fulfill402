import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { REPO_ROOT } from "./lib/paths.ts";

/**
 * Chaos ledger: N iterations of the fixed scenarios against the real API, worker supervisor and buyer
 * processes on a disposable PostgreSQL 17 database (F402_TEST_ADMIN_URL). Each iteration records the
 * nine fields below from SQL and writes docs/evidence/chaos/<sha>.json plus a markdown table beside it.
 * A guard runs after every iteration: the run stops at the first refused row, keeps that row, and still
 * writes a failed ledger, so the file never claims more than it measured.
 *
 * `--selftest` exercises every guard condition without a database: the honest iterations must be
 * accepted and each dishonest variant refused.
 */

const API_MAIN = fileURLToPath(new URL("../../apps/api/src/main.ts", import.meta.url));
const WORKER_MAIN = fileURLToPath(new URL("../../apps/worker/src/main.ts", import.meta.url));
const BUYER_MAIN = fileURLToPath(new URL("../../apps/buyer/src/main.ts", import.meta.url));
const GOLDEN_SHA = readFileSync(join(REPO_ROOT, "fixtures", "expected-report.sha256"), "utf8")
  .trim()
  .split(/\s+/)[0]!;
const BUYER_TOKEN = `f402_buyer_${"5c".repeat(32)}`;
const OPERATOR_CODE = "6d".repeat(16);
const RESULT_TIMEOUT_MS = 60_000;
const F1_BARRIER = "after_admission_commit_before_http_response";
/** A failure line is a short, single-line, structured statement; raw child output never reaches the ledger. */
const FAILURE_MAX = 140;
/** --out is a repo-relative path of plain segments, so the recorded command is built from it verbatim. */
const OUT_PATTERN = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;
const USAGE =
  "usage: pnpm lab:chaos -- --runs <n> --scenario f1|f2|f3|f3f4|f4 [--out <relative-dir>] | --selftest\n" +
  "  f3f4  kills the worker child at worker_after_claim and recovers through the durable queue (F3 then F4)\n" +
  "  f4    alias of f3f4: a recovery needs a kill on the same lab\n" +
  "  f3    kills the child and stops: the ledger must show no result, one settlement, payment SETTLED\n" +
  "  f2    arms the duplicate purchase and sends the same journaled authorization twice\n" +
  "  f1    drops the HTTP response after the admission transaction commits\n" +
  "  --selftest runs every guard condition against synthetic iterations; no database, no processes\n";

interface ConnectionInfo {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
}
interface TestDatabase {
  database: string;
  admin: ConnectionInfo;
  migrator: ConnectionInfo;
  runtime: ConnectionInfo;
  drop(): Promise<void>;
}
interface ServiceProcess {
  output(): string;
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  waitForEvent(event: string, timeoutMs?: number): Promise<Record<string, unknown>>;
  stop(signal?: NodeJS.Signals): Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
}
interface SecretFiles {
  dir: string;
  path(name: string): string;
  remove(): void;
}
interface Queryable {
  query<T extends Record<string, unknown>>(sql: string, values?: unknown[]): Promise<{ rows: T[] }>;
  end(): Promise<void>;
}

const dbModule = (await import(new URL("../../packages/db/src/index.ts", import.meta.url).href)) as {
  createPool(connection: ConnectionInfo, options?: Record<string, unknown>): Queryable;
  createRun(pool: Queryable, input: { paymentMode: string; fixtureHash: string }): Promise<{ runId: string }>;
};
const dbTesting = (await import(new URL("../../packages/db/src/testing.ts", import.meta.url).href)) as {
  createMigratedTestDatabase(): Promise<TestDatabase>;
  waitFor(condition: () => Promise<boolean>, label: string, timeoutMs?: number): Promise<void>;
};
const runtimeTesting = (await import(new URL("../../packages/runtime/src/testing.ts", import.meta.url).href)) as {
  startService(script: string, env: Record<string, string>, args?: readonly string[]): ServiceProcess;
  secretFiles(values: Record<string, string>): SecretFiles;
};
const contracts = (await import(new URL("../../packages/contracts/src/index.ts", import.meta.url).href)) as {
  DATASET_SHA256: string;
  assertSafePayload(
    value: unknown,
    options?: { allowedValues?: ReadonlySet<string>; maxBytes?: number; evidence?: boolean },
  ): void;
};

export type Scenario = "f1" | "f2" | "f3" | "f3f4" | "f4";
const SCENARIOS: readonly Scenario[] = ["f1", "f2", "f3", "f3f4", "f4"];

/** One scenario iteration, exactly the nine required fields. A kill-only run has no result to time. */
export interface ChaosIteration {
  runId: string;
  admittedToPublishedMs: number | null;
  attempts: string;
  generation: number | null;
  orderIdStable: boolean;
  orders: number;
  settlements: number;
  results: number;
  sha256: string;
}

export interface ChaosLedger {
  schema: "fulfill402.chaos.v1";
  scenario: Scenario;
  revision: string;
  treeClean: boolean;
  generatedAt: string;
  runs: number;
  host: { platform: string; node: string; pnpm: string };
  command: string;
  outcome: "passed" | "failed";
  failures: string[];
  iterations: ChaosIteration[];
}

const FIELDS = [
  "runId",
  "admittedToPublishedMs",
  "attempts",
  "generation",
  "orderIdStable",
  "orders",
  "settlements",
  "results",
  "sha256",
] as const;

/** A recovery scenario publishes exactly once; f3 stops at the kill and must publish nothing. */
function recoveryScenario(scenario: Scenario): boolean {
  return scenario !== "f3";
}

/** f3f4 (and its alias f4) publishes from a newer generation than the killed one, which is at least 1. */
function killThenRecover(scenario: Scenario): boolean {
  return scenario === "f3f4" || scenario === "f4";
}

/**
 * The refusal guard. It is the deliverable, not a formality: every condition is a claim the ledger
 * would otherwise make falsely. Returns one line per failed condition, numbered from `first`.
 */
export function violations(
  ledger: Pick<ChaosLedger, "iterations" | "scenario">,
  golden: string = GOLDEN_SHA,
  first = 1,
): string[] {
  const found: string[] = [];
  const recovery = recoveryScenario(ledger.scenario);
  ledger.iterations.forEach((iteration, index) => {
    const at = `iteration ${first + index}`;
    for (const field of FIELDS) {
      if (!recovery && field === "sha256") continue; // a killed run has no hash to record
      const value = iteration[field] as unknown;
      if (value === undefined || value === "") found.push(`${at}: ${field} is missing`);
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(iteration.runId)) {
      found.push(`${at}: runId is not a run identifier`);
    }
    if (iteration.orders !== 1) found.push(`${at}: ${iteration.orders} orders recorded, expected exactly 1`);
    if (iteration.settlements !== 1)
      found.push(`${at}: ${iteration.settlements} settlements recorded, expected exactly 1`);
    if (iteration.orderIdStable !== true) found.push(`${at}: the order id changed before publication`);
    if (recovery) {
      if (iteration.results !== 1)
        found.push(`${at}: ${iteration.results} published results recorded, expected exactly 1`);
      if (iteration.sha256 !== golden) found.push(`${at}: the published hash is not the golden fixture`);
      if (iteration.generation === null || !Number.isSafeInteger(iteration.generation) || iteration.generation < 1)
        found.push(`${at}: generation is not a positive integer`);
      else if (killThenRecover(ledger.scenario) && iteration.generation < 2)
        found.push(`${at}: the published generation did not advance past the killed attempt`);
      if (
        iteration.admittedToPublishedMs === null ||
        !Number.isSafeInteger(iteration.admittedToPublishedMs) ||
        iteration.admittedToPublishedMs <= 0
      )
        found.push(`${at}: admittedToPublishedMs is not a positive integer`);
    } else {
      if (iteration.results !== 0)
        found.push(`${at}: ${iteration.results} results recorded after a kill that must publish nothing`);
      if (iteration.admittedToPublishedMs !== null)
        found.push(`${at}: a killed run has no admitted-to-published duration`);
      if (iteration.sha256 !== "") found.push(`${at}: a killed run has no published hash`);
      if (iteration.attempts.includes("SUCCEEDED")) found.push(`${at}: a killed run recorded a successful attempt`);
    }
  });
  return found;
}

function parseArgs(input: readonly string[]): { runs: number; scenario: Scenario; out: string; selftest: boolean } {
  // pnpm 12 forwards the `--` separator itself, so a leading one is not an argument.
  const argv = input[0] === "--" ? input.slice(1) : input;
  let runs = 1;
  let scenario: Scenario = "f3f4";
  let out = "docs/evidence/chaos";
  let selftest = false;
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const next = () => {
      const value = argv[index + 1];
      if (value === undefined) throw new Error(`${flag} needs a value`);
      index += 1;
      return value;
    };
    if (flag === "--selftest") selftest = true;
    else if (flag === "--runs") runs = Number(next());
    else if (flag === "--scenario") scenario = next() as Scenario;
    else if (flag === "--out") out = next();
    else throw new Error(`unknown argument ${flag}`);
  }
  if (!SCENARIOS.includes(scenario)) throw new Error(`unknown scenario ${scenario}`);
  if (!Number.isSafeInteger(runs) || runs < 1 || runs > 50) throw new Error("--runs must be an integer from 1 to 50");
  if (out.length > 100 || !OUT_PATTERN.test(out) || out.split("/").includes("..")) {
    throw new Error(
      "--out must be a relative directory of plain segments inside the repository, at most 100 characters",
    );
  }
  return { runs, scenario, out, selftest };
}

/** Trimmed stdout, or null when git could not run or exited non-zero: a failure is never an empty answer. */
function git(args: readonly string[]): string | null {
  const result = spawnSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" });
  return result.error === undefined && result.status === 0 ? result.stdout.trim() : null;
}

/** The admin password as it appears in the URL and decoded; a ledger must contain neither. */
function adminPasswords(raw: string): string[] {
  const encoded = new URL(raw).password;
  let decoded = encoded;
  try {
    decoded = decodeURIComponent(encoded);
  } catch {
    // A malformed escape cannot be decoded; the encoded form is still scanned.
  }
  return [...new Set([encoded, decoded])].filter((value) => value !== "");
}

type Report = (context: string, error: unknown) => void;

/**
 * One bounded failure line: our context, then the error's message flattened to one line and cut to
 * FAILURE_MAX. A detail that names a lab secret, or that the evidence tripwire would refuse (an id,
 * a hash, a URL), is withheld so the failed ledger itself can still be written.
 */
export function failureText(context: string, error: unknown, secrets: readonly string[]): string {
  const raw =
    error instanceof Error ? error.message : typeof error === "string" ? error : "a non-error value was thrown";
  let detail =
    raw
      .replace(/[\p{Cc}\p{Cf}]+/gu, " ")
      .replace(/\s+/g, " ")
      .trim() || "no detail";
  if (secrets.some((secret) => secret !== "" && detail.includes(secret)))
    detail = "detail withheld (it named a lab secret)";
  let text = `${context}: ${detail}`;
  if (text.length > FAILURE_MAX) text = `${text.slice(0, FAILURE_MAX - 3)}...`;
  try {
    contracts.assertSafePayload({ failure: text }, { evidence: true });
  } catch {
    text = `${context}: detail withheld by the evidence tripwire`.slice(0, FAILURE_MAX);
  }
  return text;
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((done) => server.close(() => done()));
  return port;
}

function one<T extends Record<string, unknown>>(pool: Queryable, sql: string, values: unknown[] = []): Promise<T> {
  return pool.query<T>(sql, values).then((result) => result.rows[0]!);
}

/**
 * The one cleanup owner for a lab's processes. A process is registered the moment it is spawned, so a
 * failure during readiness, operator login or a scenario still stops it.
 */
function processOwner() {
  const processes: ServiceProcess[] = [];
  return {
    start(script: string, env: Record<string, string>, args: readonly string[] = []): ServiceProcess {
      const service = runtimeTesting.startService(script, env, args);
      processes.push(service);
      return service;
    },
    /** Stops every registered process, newest first; tries them all, then rethrows the first failure. */
    async stopAll(): Promise<void> {
      let failed = false;
      let first: unknown;
      for (const service of [...processes].reverse()) {
        try {
          await service.stop("SIGKILL");
        } catch (error) {
          if (!failed) first = error;
          failed = true;
        }
      }
      if (failed) throw first;
    },
  };
}
type ProcessOwner = ReturnType<typeof processOwner>;

interface LabResources {
  owner: ProcessOwner;
  pool?: Queryable;
  secrets?: SecretFiles;
  stateDir?: string;
  db: TestDatabase;
}

/**
 * Tears a lab down in a fixed order: the process owner, the SQL pool, the secrets and the temporary
 * state, then the database. Every step is attempted even when an earlier one throws; each failure,
 * including a failed drop, is reported rather than swallowed.
 */
async function teardown(lab: LabResources, context: string, report: Report): Promise<void> {
  const step = async (name: string, action: () => unknown) => {
    try {
      await action();
    } catch (error) {
      report(`${context} cleanup: ${name} failed`, error);
    }
  };
  await step("process stop", () => lab.owner.stopAll());
  if (lab.pool) await step("pool close", () => lab.pool!.end());
  if (lab.secrets) await step("secret removal", () => lab.secrets!.remove());
  if (lab.stateDir) await step("state removal", () => rmSync(lab.stateDir!, { recursive: true, force: true }));
  await step("database drop", () => lab.db.drop());
}

async function startLab(label: string, context: string, report: Report) {
  const db = await dbTesting.createMigratedTestDatabase();
  const owner = processOwner();
  let secrets: SecretFiles | undefined;
  let stateDir: string | undefined;
  let pool: Queryable | undefined;
  try {
    secrets = runtimeTesting.secretFiles({
      runtime: db.runtime.password,
      buyer_token: BUYER_TOKEN,
      operator_code: OPERATOR_CODE,
    });
    stateDir = mkdtempSync(join(tmpdir(), `f402-chaos-${label}-`));
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const dbEnv = {
      DB_HOST: db.runtime.host,
      DB_PORT: String(db.runtime.port),
      DB_NAME: db.database,
      DB_USER: db.runtime.user,
      DB_PASSWORD_FILE: secrets.path("runtime"),
      LOG_LEVEL: "info",
      LAB_CONTROLS_ENABLED: "1",
      LAB_BARRIER_TIMEOUT_MS: "20000",
    };
    const apiEnv = {
      ...dbEnv,
      API_HOST: "127.0.0.1",
      API_PORT: String(port),
      API_PUBLIC_ORIGIN: origin,
      BUYER_API_TOKEN_FILE: secrets.path("buyer_token"),
      OPERATOR_BOOTSTRAP_CODE_FILE: secrets.path("operator_code"),
    };
    const workerEnv = { ...dbEnv, WORKER_STATUS_FILE: join(stateDir, "worker-status.json") };
    const buyerEnv = {
      BUYER_STATE_DIR: stateDir,
      BUYER_API_BASE_URL: origin,
      BUYER_API_TOKEN_FILE: secrets.path("buyer_token"),
      LOG_LEVEL: "info",
    };
    pool = dbModule.createPool(db.runtime, { applicationName: `chaos-${label}`, max: 4 });
    const run = await dbModule.createRun(pool, { paymentMode: "simulated", fixtureHash: contracts.DATASET_SHA256 });
    let cookie = "";

    const startAll = async () => {
      const api = owner.start(API_MAIN, apiEnv);
      const worker = owner.start(WORKER_MAIN, workerEnv);
      await Promise.all([api.waitForEvent("api_ready", 45_000), worker.waitForEvent("worker_ready", 45_000)]);
      const session = await fetch(`${origin}/api/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: origin },
        body: JSON.stringify({ code: OPERATOR_CODE }),
      });
      if (session.status !== 201) throw new Error(`operator session refused with ${session.status}`);
      const setCookie = session.headers.get("set-cookie");
      if (!setCookie) throw new Error("operator session returned no cookie");
      cookie = setCookie.split(";")[0]!;
      return { api, worker };
    };

    const control = async (path: string, body: object = {}) => {
      const response = await fetch(`${origin}/api/lab/runs/${run.runId}/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: origin, Cookie: cookie },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(`control ${path} refused with ${response.status}`);
    };

    const buyProcess = (args: readonly string[] = []) =>
      owner.start(BUYER_MAIN, buyerEnv, ["purchase", "--run", run.runId, ...args]);
    const finish = async (buyer: ServiceProcess) => {
      const exit = await buyer.exited;
      // The buyer's output stays out of the error: it is not evidence and may carry request detail.
      if (exit.code !== 0)
        throw new Error(`the buyer exited with code ${exit.code ?? "none"}, signal ${exit.signal ?? "none"}`);
      const line = buyer
        .output()
        .split(/\r?\n/)
        .find((candidate) => candidate.startsWith("{"));
      if (!line) throw new Error("the buyer printed no JSON result");
      return JSON.parse(line) as Record<string, unknown>;
    };
    const buy = async (args: readonly string[] = []) => finish(buyProcess(args));

    return {
      db,
      owner,
      pool,
      secrets,
      stateDir,
      runId: run.runId,
      origin,
      startAll,
      control,
      buyProcess,
      finish,
      buy,
      cookie: () => cookie,
    };
  } catch (error) {
    await teardown(
      { owner, db, ...(pool ? { pool } : {}), ...(secrets ? { secrets } : {}), ...(stateDir ? { stateDir } : {}) },
      context,
      report,
    );
    throw error;
  }
}

type Lab = Awaited<ReturnType<typeof startLab>>;

/** Closes a started lab through its process owner, then the pool, secrets, state and database. */
async function closeLab(lab: Lab, context: string, report: Report): Promise<void> {
  await teardown(lab, context, report);
}

async function waitForResult(pool: Queryable, runId: string): Promise<void> {
  await dbTesting.waitFor(
    async () =>
      (
        await one<{ n: number }>(
          pool,
          "SELECT count(*)::int AS n FROM app.results r JOIN app.orders o ON o.id = r.order_id WHERE o.run_id = $1",
          [runId],
        )
      ).n >= 1,
    "a published result for the run",
    RESULT_TIMEOUT_MS,
  );
}

function attemptsOf(pool: Queryable, runId: string) {
  return one<{ list: string | null }>(
    pool,
    `SELECT string_agg(generation || ':' || state, ',' ORDER BY generation) AS list
       FROM app.job_attempts WHERE order_id IN (SELECT id FROM app.orders WHERE run_id = $1)`,
    [runId],
  );
}

function onlyOrderId(pool: Queryable, runId: string) {
  return one<{ id: string }>(pool, "SELECT id FROM app.orders WHERE run_id = $1", [runId]).then((row) => row.id);
}

function buyerId(result: Record<string, unknown>, when: string): string {
  const id = result["orderId"];
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id)) throw new Error(`${when} buyer reported no order id`);
  return id;
}

/**
 * The killed attempt's generation, read from the one worker.process_exited event correlated with the
 * purchased order. Its attempt must still be unfinished and its generation at least 1; nothing is
 * substituted when the exit names no generation.
 */
async function killedGeneration(pool: Queryable, runId: string, orderId: string): Promise<number> {
  const exits = async () =>
    (
      await pool.query<{ generation: string | null }>(
        `SELECT safe_payload->>'generation' AS generation FROM app.events
          WHERE run_id = $1 AND event_type = 'worker.process_exited' AND correlation_id = $2`,
        [runId, orderId],
      )
    ).rows;
  await dbTesting.waitFor(
    async () => (await exits()).length > 0,
    "the controlled worker exit for the purchased order",
    40_000,
  );
  const recorded = await exits();
  if (recorded.length !== 1)
    throw new Error(`${recorded.length} worker exits recorded for the purchased order, expected 1`);
  const text = recorded[0]!.generation;
  const generation = text === null || !/^\d+$/.test(text) ? Number.NaN : Number(text);
  if (!Number.isSafeInteger(generation) || generation < 1) {
    throw new Error("the recorded exit names no attempt generation of 1 or more");
  }
  const unfinished = await one<{ n: number }>(
    pool,
    "SELECT count(*)::int AS n FROM app.job_attempts WHERE order_id = $1 AND generation = $2 AND finished_at IS NULL",
    [orderId, generation],
  );
  if (unfinished.n !== 1) throw new Error(`no unfinished attempt at the killed generation ${generation}`);
  return generation;
}

/** Runs one scenario iteration on a fresh database and returns the nine measured fields. */
async function iterate(scenario: Scenario, index: number, report: Report): Promise<ChaosIteration> {
  const context = `iteration ${index}`;
  const lab = await startLab(`${scenario}-${index}`, context, report);
  try {
    const started = await lab.startAll();
    let buyerOrderId = "";
    let killGeneration: number | null = null;

    if (scenario === "f1") {
      await lab.control("scenarios/drop-response");
      const purchase = lab.buyProcess();
      await dbTesting.waitFor(
        async () =>
          (
            await one<{ n: number }>(
              lab.pool,
              "SELECT count(*)::int AS n FROM app.lab_checkpoints WHERE run_id = $1 AND name = $2",
              [lab.runId, F1_BARRIER],
            )
          ).n === 1,
        "the F1 barrier to be reached",
        30_000,
      );
      await lab.control(`checkpoints/${F1_BARRIER}/release`);
      const bought = await lab.finish(purchase);
      buyerOrderId = buyerId(bought, "the F1");
      // The dropped response is only proved if the buyer itself had to recover the order.
      if (bought["recovered"] !== true) throw new Error("the F1 buyer did not report recovered: true");
      await started.api.waitForEvent("lab_response_dropped", 10_000);
    } else if (scenario === "f2") {
      await lab.control("scenarios/duplicate-purchase");
      await lab.control("commands/duplicate-purchase/consume");
      const bought = await lab.buy(["--lab-duplicate"]);
      buyerOrderId = buyerId(bought, "the F2");
      const copies = Array.isArray(bought["copies"]) ? (bought["copies"] as unknown[]) : [];
      if (copies.length !== 2) throw new Error(`the F2 buyer reported ${copies.length} copies, expected 2`);
      const sameOrder = copies.every(
        (copy) =>
          typeof copy === "object" && copy !== null && (copy as Record<string, unknown>)["orderId"] === buyerOrderId,
      );
      if (!sameOrder) throw new Error("the F2 buyer did not report the same order for both copies");
    } else {
      await lab.control("scenarios/crash-worker", { checkpoint: "worker_after_claim" });
      buyerOrderId = buyerId(await lab.buy(), "the F3");
      killGeneration = await killedGeneration(lab.pool, lab.runId, buyerOrderId);
      if (scenario !== "f3") {
        await lab.control("scenarios/restart-recover");
        await waitForResult(lab.pool, lab.runId);
        const recovered = await lab.buy();
        const recoveredId = buyerId(recovered, "the recovery");
        if (recovered["recovered"] !== true) throw new Error("the recovery buyer did not report recovered: true");
        if (recoveredId !== buyerOrderId)
          throw new Error("the recovery buyer reported a different order than the purchase");
      }
    }

    if (scenario !== "f3") await waitForResult(lab.pool, lab.runId);

    if (scenario === "f2") {
      // One binding: a single payment row for the order, one (payer, nonce), and no other payment at all.
      const binding = await one<{ payments: number; bindings: number; total: number }>(
        lab.pool,
        `SELECT count(*)::int AS payments, count(DISTINCT (payer, nonce))::int AS bindings,
                (SELECT count(*)::int FROM app.payments) AS total
           FROM app.payments WHERE order_id = $1`,
        [buyerOrderId],
      );
      if (binding.payments !== 1 || binding.bindings !== 1 || binding.total !== 1) {
        throw new Error(
          `the F2 order has ${binding.payments} payment row(s) and ${binding.bindings} binding(s) of ${binding.total} in total, expected exactly 1`,
        );
      }
    }

    const totals = await one<{ orders: number; settlements: number; results: number }>(
      lab.pool,
      `SELECT (SELECT count(*)::int FROM app.orders WHERE run_id = $1) AS orders,
              (SELECT count(*)::int FROM app.simulated_settlements) AS settlements,
              (SELECT count(*)::int FROM app.results) AS results`,
      [lab.runId],
    );
    const distinct = await one<{ n: number }>(
      lab.pool,
      "SELECT count(DISTINCT id)::int AS n FROM app.orders WHERE run_id = $1",
      [lab.runId],
    );
    const attempts = (await attemptsOf(lab.pool, lab.runId)).list ?? "";

    if (scenario === "f3") {
      const onlyOrder = await onlyOrderId(lab.pool, lab.runId);
      // Always one row: an absent payment reads as null, a second one fails the scalar subquery.
      const payment = await one<{ state: string | null }>(
        lab.pool,
        "SELECT (SELECT state FROM app.payments WHERE order_id = $1) AS state",
        [buyerOrderId],
      );
      if (payment.state !== "SETTLED") throw new Error(`the killed run's payment is ${payment.state ?? "absent"}`);
      if (attempts.includes("SUCCEEDED")) throw new Error(`the killed run recorded a successful attempt: ${attempts}`);
      return {
        runId: lab.runId,
        admittedToPublishedMs: null,
        attempts,
        generation: null,
        orderIdStable: distinct.n === 1 && buyerOrderId === onlyOrder,
        orders: totals.orders,
        settlements: totals.settlements,
        results: totals.results,
        sha256: "",
      };
    }

    const published = await one<{
      order_id: string;
      generation: number;
      sha256: string;
      created_at: Date;
      admitted_at: Date;
    }>(
      lab.pool,
      `SELECT o.id AS order_id, r.generation, r.sha256, r.created_at, o.created_at AS admitted_at
         FROM app.results r JOIN app.orders o ON o.id = r.order_id WHERE o.run_id = $1`,
      [lab.runId],
    );
    if (killGeneration !== null && !(published.generation > killGeneration)) {
      throw new Error(
        `the published generation ${published.generation} did not advance past the kill at ${killGeneration}`,
      );
    }
    return {
      runId: lab.runId,
      admittedToPublishedMs: Math.round(published.created_at.getTime() - published.admitted_at.getTime()),
      attempts,
      generation: published.generation,
      orderIdStable: distinct.n === 1 && buyerOrderId === published.order_id,
      orders: totals.orders,
      settlements: totals.settlements,
      results: totals.results,
      sha256: published.sha256,
    };
  } finally {
    await closeLab(lab, context, report);
  }
}

function markdown(ledger: ChaosLedger, refused: readonly number[]): string {
  const head = [
    `# Chaos ledger — ${ledger.scenario}`,
    "",
    `Revision \`${ledger.revision}\`${ledger.treeClean ? " (clean tree)" : " (dirty tree)"} · ${ledger.runs} iteration(s) · host ${ledger.host.platform}, Node ${ledger.host.node}, pnpm ${ledger.host.pnpm}`,
    "",
    `Command: \`${ledger.command}\``,
    "",
    "Payments are simulated (ADR-070); this is not chain evidence.",
    "",
    `| # | runId | admitted→published ms | attempts | generation | order id stable | orders | settlements | results | sha256 | verdict |`,
    `| - | ----- | --------------------- | -------- | ---------- | --------------- | ------ | ----------- | ------- | ------ | ------- |`,
  ];
  const rows = ledger.iterations.map(
    (iteration, index) =>
      `| ${index + 1} | \`${iteration.runId}\` | ${iteration.admittedToPublishedMs ?? "—"} | ${iteration.attempts} | ${iteration.generation ?? "—"} | ${iteration.orderIdStable} | ${iteration.orders} | ${iteration.settlements} | ${iteration.results} | ${iteration.sha256 === "" ? "—" : `\`${iteration.sha256}\``} | ${refused.includes(index) ? "refused" : "ok"} |`,
  );
  const lines = [...head, ...rows, "", `Outcome: **${ledger.outcome}**.`];
  for (const failure of ledger.failures) lines.push(`- refused: ${failure}`);
  return `${lines.join("\n")}\n`;
}

function writeLedger(
  ledger: ChaosLedger,
  out: string,
  refused: readonly number[],
  secrets: readonly string[],
): { json: string; markdown: string } {
  const json = `${JSON.stringify(ledger, null, 2)}\n`;
  const rendered = markdown(ledger, refused);
  for (const secret of secrets) {
    if (secret === "") continue;
    if (json.includes(secret)) throw new Error("refused: the JSON ledger contains a lab secret");
    if (rendered.includes(secret)) throw new Error("refused: the markdown ledger contains a lab secret");
  }
  const directory = resolve(REPO_ROOT, out);
  mkdirSync(directory, { recursive: true });
  const stem = ledger.revision.slice(0, 7);
  const jsonPath = join(directory, `${stem}.json`);
  const mdPath = join(directory, `${stem}.md`);
  if (existsSync(jsonPath)) {
    const existing = JSON.parse(readFileSync(jsonPath, "utf8")) as { scenario?: string };
    if (existing.scenario !== ledger.scenario) {
      throw new Error(
        `refused: ${jsonPath} already records ${existing.scenario}; run another scenario with its own --out directory`,
      );
    }
  }
  writeFileSync(jsonPath, json);
  writeFileSync(mdPath, rendered);
  return { json: jsonPath, markdown: mdPath };
}

function selftest(): number {
  // f1 and f2 publish from their first attempt.
  const first: ChaosIteration = {
    runId: "00000000-0000-4000-8000-000000000000",
    admittedToPublishedMs: 1200,
    attempts: "1:SUCCEEDED",
    generation: 1,
    orderIdStable: true,
    orders: 1,
    settlements: 1,
    results: 1,
    sha256: GOLDEN_SHA,
  };
  // f3f4 publishes from the generation after the killed one.
  const recovered: ChaosIteration = { ...first, attempts: "1:ABANDONED,2:SUCCEEDED", generation: 2 };
  // f3 stops at the kill: the claimed attempt is still running and nothing succeeded.
  const killed: ChaosIteration = {
    ...first,
    admittedToPublishedMs: null,
    attempts: "1:RUNNING",
    generation: null,
    results: 0,
    sha256: "",
  };
  // Each dishonest variant must be refused by exactly the one guard line it names, so a disabled line
  // cannot hide behind another that happens to bite on the same row.
  const cases: { name: string; iteration: ChaosIteration; scenario: Scenario; refusedBy?: RegExp }[] = [
    { name: "honest f1", iteration: first, scenario: "f1" },
    { name: "honest f2", iteration: first, scenario: "f2" },
    { name: "honest recovery", iteration: recovered, scenario: "f3f4" },
    { name: "honest recovery (f4 alias)", iteration: recovered, scenario: "f4" },
    { name: "honest kill", iteration: killed, scenario: "f3" },
    {
      name: "missing field",
      iteration: { ...recovered, attempts: "" },
      scenario: "f3f4",
      refusedBy: /attempts is missing/,
    },
    {
      name: "kill missing field",
      iteration: { ...killed, attempts: "" },
      scenario: "f3",
      refusedBy: /attempts is missing/,
    },
    {
      name: "bad run id",
      iteration: { ...recovered, runId: "not-a-run" },
      scenario: "f3f4",
      refusedBy: /runId is not/,
    },
    { name: "two orders", iteration: { ...recovered, orders: 2 }, scenario: "f3f4", refusedBy: /2 orders/ },
    {
      name: "two settlements",
      iteration: { ...recovered, settlements: 2 },
      scenario: "f3f4",
      refusedBy: /2 settlements/,
    },
    { name: "no settlement", iteration: { ...first, settlements: 0 }, scenario: "f2", refusedBy: /0 settlements/ },
    {
      name: "changed order id",
      iteration: { ...first, orderIdStable: false },
      scenario: "f1",
      refusedBy: /order id changed/,
    },
    {
      name: "two results",
      iteration: { ...recovered, results: 2 },
      scenario: "f3f4",
      refusedBy: /2 published results/,
    },
    { name: "no result", iteration: { ...first, results: 0 }, scenario: "f1", refusedBy: /0 published results/ },
    { name: "wrong hash", iteration: { ...recovered, sha256: "0".repeat(64) }, scenario: "f3f4", refusedBy: /golden/ },
    {
      name: "missing generation",
      iteration: { ...first, generation: null },
      scenario: "f2",
      refusedBy: /generation is not/,
    },
    { name: "zero generation", iteration: { ...first, generation: 0 }, scenario: "f2", refusedBy: /generation is not/ },
    {
      name: "fractional generation",
      iteration: { ...first, generation: 1.5 },
      scenario: "f1",
      refusedBy: /generation is not/,
    },
    {
      name: "recovery from the killed generation",
      iteration: { ...recovered, attempts: "1:SUCCEEDED", generation: 1 },
      scenario: "f3f4",
      refusedBy: /did not advance past the killed attempt/,
    },
    {
      name: "missing duration",
      iteration: { ...recovered, admittedToPublishedMs: null },
      scenario: "f3f4",
      refusedBy: /admittedToPublishedMs/,
    },
    {
      name: "zero duration",
      iteration: { ...recovered, admittedToPublishedMs: 0 },
      scenario: "f3f4",
      refusedBy: /admittedToPublishedMs/,
    },
    {
      name: "fractional duration",
      iteration: { ...first, admittedToPublishedMs: 1.5 },
      scenario: "f1",
      refusedBy: /admittedToPublishedMs/,
    },
    { name: "kill with two orders", iteration: { ...killed, orders: 2 }, scenario: "f3", refusedBy: /2 orders/ },
    {
      name: "kill with no settlement",
      iteration: { ...killed, settlements: 0 },
      scenario: "f3",
      refusedBy: /0 settlements/,
    },
    {
      name: "kill lost its order",
      iteration: { ...killed, orderIdStable: false },
      scenario: "f3",
      refusedBy: /order id changed/,
    },
    { name: "kill published anyway", iteration: { ...killed, results: 1 }, scenario: "f3", refusedBy: /after a kill/ },
    {
      name: "kill with a duration",
      iteration: { ...killed, admittedToPublishedMs: 900 },
      scenario: "f3",
      refusedBy: /duration/,
    },
    {
      name: "kill with a hash",
      iteration: { ...killed, sha256: GOLDEN_SHA },
      scenario: "f3",
      refusedBy: /no published hash/,
    },
    {
      name: "kill with a successful attempt",
      iteration: { ...killed, attempts: "1:SUCCEEDED" },
      scenario: "f3",
      refusedBy: /successful attempt/,
    },
  ];
  let ok = true;
  for (const item of cases) {
    const faults = violations({ iterations: [item.iteration], scenario: item.scenario });
    const right = item.refusedBy ? faults.length === 1 && item.refusedBy.test(faults[0]!) : faults.length === 0;
    if (!right) ok = false;
    const seen = faults.length === 0 ? "accepted" : `refused by ${faults.length} line(s): ${faults.join("; ")}`;
    console.log(`${right ? "ok  " : "FAIL"} ${item.name}: ${seen}`);
  }

  // A failure line is one bounded line that the evidence tripwire and the secret scan both accept.
  const noisy = new Error(`buyer said\n${"x".repeat(300)} 00000000-0000-4000-8000-000000000000 ${OPERATOR_CODE}`);
  for (const [name, text] of [
    ["failure text with a secret", failureText("iteration 1 did not complete", noisy, [OPERATOR_CODE])],
    ["failure text with an id", failureText("iteration 1 did not complete", new Error(`order ${first.runId}`), [])],
    ["long failure text", failureText("iteration 1 did not complete", new Error("y ".repeat(200)), [])],
  ] as const) {
    let safe = true;
    try {
      contracts.assertSafePayload({ failure: text }, { evidence: true });
    } catch {
      safe = false;
    }
    const right = safe && text.length <= FAILURE_MAX && !/[\r\n]/.test(text) && !text.includes(OPERATOR_CODE);
    if (!right) ok = false;
    console.log(`${right ? "ok  " : "FAIL"} ${name}: ${text}`);
  }
  console.log(ok ? "selftest: every guard condition behaves" : "selftest: a guard does not bite");
  return ok ? 0 : 1;
}

async function main(): Promise<number> {
  let options: ReturnType<typeof parseArgs>;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n${USAGE}`);
    return 2;
  }
  if (options.selftest) return selftest();
  const adminUrl = process.env["F402_TEST_ADMIN_URL"];
  if (!adminUrl) {
    process.stderr.write("lab:chaos needs F402_TEST_ADMIN_URL (a disposable PostgreSQL 17 admin connection)\n");
    return 2;
  }
  let scanned: string[];
  try {
    scanned = [BUYER_TOKEN, OPERATOR_CODE, ...adminPasswords(adminUrl)];
  } catch {
    process.stderr.write("lab:chaos: F402_TEST_ADMIN_URL is not a URL\n");
    return 2;
  }

  // Provenance is required before anything runs: a ledger without a real HEAD, or with a tree state
  // that could not be read, would claim a revision or a clean tree it never checked.
  const revision = git(["rev-parse", "--verify", "HEAD"]);
  if (revision === null || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(revision)) {
    process.stderr.write("lab:chaos needs a git checkout with a valid HEAD to record the tested revision\n");
    return 2;
  }
  const status = git(["status", "--porcelain", "--untracked-files=no"]);
  if (status === null) {
    process.stderr.write("lab:chaos could not read git status, so it cannot say whether the tree is clean\n");
    return 2;
  }
  const treeClean = status === "";

  const scenario: Scenario = options.scenario === "f4" ? "f3f4" : options.scenario;
  const iterations: ChaosIteration[] = [];
  const failures: string[] = [];
  const refused: number[] = [];
  const report: Report = (context, error) => failures.push(failureText(context, error, scanned));
  for (let index = 1; index <= options.runs; index += 1) {
    try {
      const iteration = await iterate(scenario, index, report);
      iterations.push(iteration);
      const rowFaults = violations({ iterations: [iteration], scenario }, GOLDEN_SHA, index);
      if (rowFaults.length > 0) {
        refused.push(iterations.length - 1);
        failures.push(...rowFaults);
        console.log(`${scenario} #${index}: refused — ${rowFaults[0]}`);
        break;
      }
      console.log(
        `${scenario} #${index}: ${iteration.admittedToPublishedMs ?? "no result"} ms, attempts ${iteration.attempts}, generation ${iteration.generation ?? "—"}, orders ${iteration.orders}, settlements ${iteration.settlements}, results ${iteration.results}, sha ${iteration.sha256 === "" ? "—" : `${iteration.sha256.slice(0, 8)}…`}`,
      );
    } catch (error) {
      report(`iteration ${index} did not complete`, error);
      break;
    }
  }

  // A wrong hash is recorded without the value: the evidence allowlist admits only the golden hash.
  for (const iteration of iterations) {
    if (iteration.sha256 !== "" && iteration.sha256 !== GOLDEN_SHA) {
      const line = `iteration ${iterations.indexOf(iteration) + 1}: the published hash is not the golden fixture`;
      if (!failures.includes(line)) failures.push(line);
      iteration.sha256 = "";
    }
  }

  const ledger: ChaosLedger = {
    schema: "fulfill402.chaos.v1",
    scenario,
    revision,
    treeClean,
    generatedAt: new Date().toISOString(),
    runs: iterations.length,
    host: {
      platform: process.platform,
      node: process.version,
      pnpm: process.env["npm_config_user_agent"]?.split(" ")[0] ?? "pnpm",
    },
    // Built from the parsed options, never from raw argv: only validated values reach the evidence.
    command: `pnpm lab:chaos -- --runs ${options.runs} --scenario ${options.scenario} --out ${options.out}`,
    outcome: "passed",
    failures,
    iterations,
  };
  if (iterations.length !== options.runs)
    failures.push(`only ${iterations.length} of ${options.runs} iterations completed`);
  ledger.outcome = failures.length === 0 ? "passed" : "failed";

  // Only identifiers, the golden hash and the tested revision may pass the evidence tripwire.
  // The command is built from parsed options, never from raw argv, so it is safe to allow verbatim.
  const recordedCommand = `pnpm lab:chaos -- --runs ${options.runs} --scenario ${options.scenario} --out ${options.out}`;
  const allowed = new Set([GOLDEN_SHA, revision, recordedCommand, ...iterations.map((iteration) => iteration.runId)]);
  contracts.assertSafePayload(ledger, { evidence: true, maxBytes: 256 * 1024, allowedValues: allowed });

  // The admin password is scanned both as written in the URL and decoded.
  const written = writeLedger(ledger, options.out, refused, scanned);
  console.log(`wrote ${written.json} and ${written.markdown}`);
  for (const failure of failures) console.error(`refused: ${failure}`);
  console.log(
    failures.length === 0
      ? `outcome: passed (${iterations.length} iteration(s))`
      : `outcome: failed (${failures.length} condition(s))`,
  );
  return failures.length === 0 ? 0 : 1;
}

process.exit(await main());
