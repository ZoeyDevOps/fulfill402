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
const USAGE =
  "usage: pnpm lab:chaos -- --runs <n> --scenario f1|f2|f3|f3f4|f4 [--out <dir>] | --selftest\n" +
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

/**
 * The refusal guard. It is the deliverable, not a formality: every condition is a claim the ledger
 * would otherwise make falsely. Returns one line per failed condition.
 */
export function violations(
  ledger: Pick<ChaosLedger, "iterations" | "scenario">,
  golden: string = GOLDEN_SHA,
): string[] {
  const found: string[] = [];
  const recovery = recoveryScenario(ledger.scenario);
  ledger.iterations.forEach((iteration, index) => {
    const at = `iteration ${index + 1}`;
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
      if (iteration.generation === null || !Number.isSafeInteger(iteration.generation))
        found.push(`${at}: generation is missing`);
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
  return { runs, scenario, out, selftest };
}

function git(args: readonly string[]): string {
  const result = spawnSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : "";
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

async function startLab(label: string) {
  const db = await dbTesting.createMigratedTestDatabase();
  const services: ServiceProcess[] = [];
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
      const api = runtimeTesting.startService(API_MAIN, apiEnv);
      const worker = runtimeTesting.startService(WORKER_MAIN, workerEnv);
      services.push(api, worker);
      await Promise.all([api.waitForEvent("api_ready", 45_000), worker.waitForEvent("worker_ready", 45_000)]);
      const session = await fetch(`${origin}/api/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: origin },
        body: JSON.stringify({ code: OPERATOR_CODE }),
      });
      if (session.status !== 201) throw new Error(`operator session refused with ${session.status}`);
      cookie = session.headers.get("set-cookie")!.split(";")[0]!;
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

    const buyProcess = (args: readonly string[] = []) => {
      const buyer = runtimeTesting.startService(BUYER_MAIN, buyerEnv, ["purchase", "--run", run.runId, ...args]);
      services.push(buyer);
      return buyer;
    };
    const finish = async (buyer: ServiceProcess) => {
      const exit = await buyer.exited;
      if (exit.code !== 0) throw new Error(`buyer exited ${exit.code}: ${buyer.output().slice(-400)}`);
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
    for (const service of [...services].reverse()) await service.stop("SIGKILL").catch(() => undefined);
    await pool?.end().catch(() => undefined);
    secrets?.remove();
    if (stateDir) rmSync(stateDir, { recursive: true, force: true });
    await db.drop().catch(() => undefined);
    throw error;
  }
}

type Lab = Awaited<ReturnType<typeof startLab>>;

async function closeLab(lab: Lab, services: readonly ServiceProcess[], failures: string[]): Promise<void> {
  for (const service of [...services].reverse()) await service.stop("SIGKILL").catch(() => undefined);
  await lab.pool.end().catch((error: Error) => failures.push(`pool close failed: ${error.message}`));
  lab.secrets.remove();
  rmSync(lab.stateDir, { recursive: true, force: true });
  await lab.db.drop().catch((error: Error) => failures.push(`database drop failed: ${error.message}`));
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
    `a published result for run ${runId}`,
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

/** Runs one scenario iteration on a fresh database and returns the nine measured fields. */
async function iterate(scenario: Scenario, index: number, failures: string[]): Promise<ChaosIteration> {
  const lab = await startLab(`${scenario}-${index}`);
  const services: ServiceProcess[] = [];
  try {
    const started = await lab.startAll();
    services.push(started.api, started.worker);
    let buyerOrderId = "";
    let killGeneration = 0;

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
      buyerOrderId = buyerId(await lab.finish(purchase), "the F1");
      await started.api.waitForEvent("lab_response_dropped", 10_000);
    } else if (scenario === "f2") {
      await lab.control("scenarios/duplicate-purchase");
      await lab.control("commands/duplicate-purchase/consume");
      buyerOrderId = buyerId(await lab.buy(["--lab-duplicate"]), "the F2");
    } else {
      await lab.control("scenarios/crash-worker", { checkpoint: "worker_after_claim" });
      buyerOrderId = buyerId(await lab.buy(), "the F3");
      await dbTesting.waitFor(
        async () =>
          (
            await one<{ n: number }>(
              lab.pool,
              "SELECT count(*)::int AS n FROM app.events WHERE run_id = $1 AND event_type = 'worker.process_exited'",
              [lab.runId],
            )
          ).n > 0,
        "the controlled worker exit to be recorded",
        40_000,
      );
      const killed = await one<{ generation: number | null }>(
        lab.pool,
        "SELECT max(generation) AS generation FROM app.job_attempts WHERE order_id = $1",
        [buyerOrderId],
      );
      killGeneration = killed.generation ?? 0;
      if (scenario !== "f3") {
        await lab.control("scenarios/restart-recover");
        await waitForResult(lab.pool, lab.runId);
        const recovered = await lab.buy();
        const recoveredId = buyerId(recovered, "the recovery");
        if (recovered["recovered"] !== true) throw new Error("the recovery buyer did not report recovered: true");
        if (recoveredId !== buyerOrderId) {
          throw new Error(`the recovered buyer reported order ${recoveredId}, not ${buyerOrderId}`);
        }
      }
    }

    if (scenario !== "f3") await waitForResult(lab.pool, lab.runId);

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
      const payment = await one<{ state: string | null }>(
        lab.pool,
        "SELECT p.state FROM app.payments p JOIN app.orders o ON o.id = p.order_id WHERE o.run_id = $1",
        [lab.runId],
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
    if (killGeneration > 0 && published.generation <= killGeneration) {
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
    await closeLab(lab, services, failures);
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
  const stem = ledger.revision.slice(0, 7) || "unknown";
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
  const base: ChaosIteration = {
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
  const killed: ChaosIteration = {
    ...base,
    admittedToPublishedMs: null,
    generation: null,
    results: 0,
    sha256: "",
  };
  const cases: { name: string; iteration: ChaosIteration; scenario: Scenario; expect: "accepted" | "refused" }[] = [
    { name: "honest recovery", iteration: base, scenario: "f3f4", expect: "accepted" },
    { name: "two orders", iteration: { ...base, orders: 2 }, scenario: "f3f4", expect: "refused" },
    { name: "two settlements", iteration: { ...base, settlements: 2 }, scenario: "f3f4", expect: "refused" },
    { name: "two results", iteration: { ...base, results: 2 }, scenario: "f3f4", expect: "refused" },
    { name: "changed order id", iteration: { ...base, orderIdStable: false }, scenario: "f3f4", expect: "refused" },
    { name: "wrong hash", iteration: { ...base, sha256: "0".repeat(64) }, scenario: "f3f4", expect: "refused" },
    { name: "missing generation", iteration: { ...base, generation: null }, scenario: "f3f4", expect: "refused" },
    { name: "zero duration", iteration: { ...base, admittedToPublishedMs: 0 }, scenario: "f3f4", expect: "refused" },
    { name: "bad run id", iteration: { ...base, runId: "not-a-run" }, scenario: "f3f4", expect: "refused" },
    { name: "honest kill", iteration: killed, scenario: "f3", expect: "accepted" },
    { name: "kill published anyway", iteration: { ...killed, results: 1 }, scenario: "f3", expect: "refused" },
    {
      name: "kill with a duration",
      iteration: { ...killed, admittedToPublishedMs: 900 },
      scenario: "f3",
      expect: "refused",
    },
    { name: "kill lost its order", iteration: { ...killed, orderIdStable: false }, scenario: "f3", expect: "refused" },
  ];
  let ok = true;
  for (const item of cases) {
    const faults = violations({ iterations: [item.iteration], scenario: item.scenario });
    const accepted = faults.length === 0;
    const right = accepted === (item.expect === "accepted");
    if (!right) ok = false;
    console.log(
      `${right ? "ok  " : "FAIL"} ${item.name}: ${accepted ? "accepted" : "refused"}${right ? "" : ` (expected ${item.expect})`}`,
    );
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
  if (!process.env["F402_TEST_ADMIN_URL"]) {
    process.stderr.write("lab:chaos needs F402_TEST_ADMIN_URL (a disposable PostgreSQL 17 admin connection)\n");
    return 2;
  }

  const scenario: Scenario = options.scenario === "f4" ? "f3f4" : options.scenario;
  const revision = git(["rev-parse", "HEAD"]);
  const treeClean = git(["status", "--porcelain", "--untracked-files=no"]) === "";
  const iterations: ChaosIteration[] = [];
  const failures: string[] = [];
  const refused: number[] = [];
  for (let index = 1; index <= options.runs; index += 1) {
    try {
      const iteration = await iterate(scenario, index, failures);
      iterations.push(iteration);
      const rowFaults = violations({ iterations: [iteration], scenario });
      if (rowFaults.length > 0) {
        refused.push(iterations.length - 1);
        failures.push(...rowFaults.map((fault) => `iteration ${index}: ${fault}`));
        console.log(`${scenario} #${index}: refused — ${rowFaults[0]}`);
        break;
      }
      console.log(
        `${scenario} #${index}: ${iteration.admittedToPublishedMs ?? "no result"} ms, attempts ${iteration.attempts}, generation ${iteration.generation ?? "—"}, orders ${iteration.orders}, settlements ${iteration.settlements}, results ${iteration.results}, sha ${iteration.sha256 === "" ? "—" : `${iteration.sha256.slice(0, 8)}…`}`,
      );
    } catch (error) {
      failures.push(`iteration ${index} did not complete: ${(error as Error).message}`);
      break;
    }
  }

  // A wrong hash is recorded without the value: the evidence allowlist admits only the golden hash.
  for (const iteration of iterations) {
    if (iteration.sha256 !== "" && iteration.sha256 !== GOLDEN_SHA) {
      failures.push(`iteration ${iterations.indexOf(iteration) + 1}: the published hash is not the golden fixture`);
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
    command: `pnpm lab:chaos -- ${(process.argv[2] === "--" ? process.argv.slice(3) : process.argv.slice(2)).join(" ")}`,
    outcome: "passed",
    failures,
    iterations,
  };
  if (iterations.length !== options.runs)
    failures.push(`only ${iterations.length} of ${options.runs} iterations completed`);
  ledger.outcome = failures.length === 0 ? "passed" : "failed";

  // Only identifiers, the golden hash and the tested revision may pass the evidence tripwire.
  const allowed = new Set([GOLDEN_SHA, revision, ...iterations.map((iteration) => iteration.runId)]);
  contracts.assertSafePayload(ledger, { evidence: true, maxBytes: 256 * 1024, allowedValues: allowed });

  const databasePassword = new URL(process.env["F402_TEST_ADMIN_URL"]!).password;
  const written = writeLedger(ledger, options.out, refused, [BUYER_TOKEN, OPERATOR_CODE, databasePassword]);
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
