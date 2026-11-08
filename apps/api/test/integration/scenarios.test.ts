import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { assertSafePayload, DATASET_SHA256, QUEUE, validateTrace } from "@fulfill402/contracts";
import { createPool, createRun } from "@fulfill402/db";
import { createMigratedTestDatabase, waitFor, type TestDatabase } from "@fulfill402/db/testing";
import { DEFAULT_WEB_DIST_DIR, REPO_ROOT } from "@fulfill402/runtime";
import { secretFiles, startService, type ServiceProcess } from "@fulfill402/runtime/testing";
import { readBuyerJournal } from "../../../buyer/src/journal.ts";

/**
 * M4: the four fixed scenarios F1-F4 (docs/07) against real processes — the API, the worker
 * supervisor with its fixed child, and the buyer CLI — on a real PostgreSQL database, driven only
 * through the authenticated loopback lab controls. Each scenario exports an allowlisted assertion
 * summary; `pnpm lab:scenarios` writes them under docs/evidence (F402_SCENARIO_EVIDENCE_DIR).
 */
const API_MAIN = fileURLToPath(new URL("../../src/main.ts", import.meta.url));
const WORKER_MAIN = fileURLToPath(new URL("../../../worker/src/main.ts", import.meta.url));
const BUYER_MAIN = fileURLToPath(new URL("../../../buyer/src/main.ts", import.meta.url));
const GOLDEN_SHA = readFileSync(new URL("../../../../fixtures/expected-report.sha256", import.meta.url), "utf8").trim().split(/\s+/)[0]!;
const BUYER_TOKEN = `f402_buyer_${"5c".repeat(32)}`;
const OPERATOR_CODE = "6d".repeat(16);
/** Documented recovery bound after a kill (ADR-054): heartbeat loss + monitor interval + retry delay + polling, plus a child start. */
const RECOVERY_BOUND_MS = (QUEUE.options.heartbeatSeconds + QUEUE.supervisor.monitorIntervalSeconds + QUEUE.options.retryDelay + 10) * 1000;
const EVIDENCE_DIR = process.env["F402_SCENARIO_EVIDENCE_DIR"] ? resolve(REPO_ROOT, process.env["F402_SCENARIO_EVIDENCE_DIR"]) : undefined;
/** The tested commit and whether the tree matched it, as lab:scenarios observed them (M6). */
const REVISION = /^[0-9a-f]{40}$/.test(process.env["F402_EVIDENCE_REVISION"] ?? "") ? process.env["F402_EVIDENCE_REVISION"]! : undefined;
const TREE_CLEAN = process.env["F402_EVIDENCE_TREE_CLEAN"] === "1";
const running: ServiceProcess[] = [];
const databases: TestDatabase[] = [];
const scratch = mkdtempSync(join(tmpdir(), "f402-scenarios-"));

afterAll(async () => {
  for (const service of running) if (service.child.exitCode === null && service.child.signalCode === null) await service.stop("SIGKILL");
  for (const db of databases) await db.drop();
  rmSync(scratch, { recursive: true, force: true });
});

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>(done => server.close(() => done()));
  return port;
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

type Checks = Record<string, boolean>;

/** Validates the summary against the evidence allowlist and the lab's secrets, then writes it. */
function exportSummary(lab: Lab, scenario: string, summary: { title: string; ids: Record<string, string | null>; durationsMs: Record<string, number>; observed: Record<string, unknown>; checks: Checks }) {
  const document = { schema: "fulfill402.scenario.v1", scenario, title: summary.title, paymentMode: "simulated",
    outcome: Object.values(summary.checks).every(Boolean) ? "passed" : "failed", generatedAt: new Date().toISOString(),
    ...(REVISION ? { revision: REVISION, treeClean: TREE_CLEAN } : {}),
    ids: summary.ids, durationsMs: summary.durationsMs, observed: summary.observed, checks: summary.checks };
  // Identifiers and the tested revision are public values; everything else must pass the evidence allowlist unchanged.
  const identifiers = Object.values(summary.ids).filter((id): id is string => typeof id === "string");
  assertSafePayload(document as never, { evidence: true, allowedValues: new Set([GOLDEN_SHA, ...identifiers, ...(REVISION ? [REVISION] : [])]) });
  const text = `${JSON.stringify(document, null, 2)}\n`;
  for (const secret of lab.secrets()) expect(text.includes(secret), "a secret value reached the scenario summary").toBe(false);
  if (EVIDENCE_DIR) {
    mkdirSync(EVIDENCE_DIR, { recursive: true });
    writeFileSync(join(EVIDENCE_DIR, `scenario-${scenario}.json`), text);
  }
  return document;
}

/**
 * M6 (ADR-066): the scenario's sanitized trace, exported by the operator through the live API route at
 * the point the summary describes. The exact response bytes are validated, scanned for the lab's
 * secrets and written next to the summary, so `pnpm trace:validate` can recheck the committed file.
 */
async function exportScenarioTrace(lab: Lab, scenario: string) {
  const response = await fetch(`${lab.origin}/api/runs/${lab.runId}/export`, { headers: { Cookie: lab.cookie() } });
  const text = await response.text();
  for (const secret of lab.secrets()) expect(text.includes(secret), "a secret value reached the exported trace").toBe(false);
  const checked = response.status === 200 ? validateTrace(JSON.parse(text), { runId: lab.runId, text }) : undefined;
  const trace = checked?.ok ? checked.trace : undefined;
  if (EVIDENCE_DIR && trace) {
    mkdirSync(EVIDENCE_DIR, { recursive: true });
    writeFileSync(join(EVIDENCE_DIR, `trace-${scenario}.json`), text);
  }
  const first = (type: string) => trace?.events.find(event => event.eventType === type)?.seq;
  return { status: response.status, valid: trace !== undefined, events: trace?.eventCount ?? 0, first };
}

type Lab = Awaited<ReturnType<typeof startLab>>;

/** One scenario lab: a fresh database (the retained volume), a run, the API and worker host with lab controls on. */
async function startLab(label: string) {
  const db = await createMigratedTestDatabase();
  databases.push(db);
  const secrets = secretFiles({ runtime: db.runtime.password, buyer_token: BUYER_TOKEN, operator_code: OPERATOR_CODE });
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const stateDir = join(scratch, `${label}-buyer`);
  const dbEnv = { DB_HOST: db.runtime.host, DB_PORT: String(db.runtime.port), DB_NAME: db.database, DB_USER: db.runtime.user,
    DB_PASSWORD_FILE: secrets.path("runtime"), LOG_LEVEL: "info", LAB_CONTROLS_ENABLED: "1", LAB_BARRIER_TIMEOUT_MS: "20000" };
  const apiEnv = { ...dbEnv, API_HOST: "127.0.0.1", API_PORT: String(port), API_PUBLIC_ORIGIN: origin,
    BUYER_API_TOKEN_FILE: secrets.path("buyer_token"), OPERATOR_BOOTSTRAP_CODE_FILE: secrets.path("operator_code") };
  const workerEnv = { ...dbEnv, WORKER_STATUS_FILE: join(scratch, `${label}-worker-status.json`) };
  const buyerEnv = { BUYER_STATE_DIR: stateDir, BUYER_API_BASE_URL: origin, BUYER_API_TOKEN_FILE: secrets.path("buyer_token"), LOG_LEVEL: "info" };
  const pool = createPool(db.runtime, { applicationName: `m4-${label}`, max: 4 });
  const run = await createRun(pool, { paymentMode: "simulated", fixtureHash: DATASET_SHA256 });
  let cookie = "";

  const services = { api: undefined as unknown as ServiceProcess, worker: undefined as unknown as ServiceProcess };
  const startAll = async () => {
    services.api = startService(API_MAIN, apiEnv);
    services.worker = startService(WORKER_MAIN, workerEnv);
    running.push(services.api, services.worker);
    const [, ready] = await Promise.all([services.api.waitForEvent("api_ready", 30_000), services.worker.waitForEvent("worker_ready", 30_000)]);
    const session = await fetch(`${origin}/api/session`, { method: "POST", headers: { "Content-Type": "application/json", Origin: origin }, body: JSON.stringify({ code: OPERATOR_CODE }) });
    expect(session.status).toBe(201);
    cookie = session.headers.get("set-cookie")!.split(";")[0]!;
    return { apiPid: services.api.child.pid!, workerPid: services.worker.child.pid!, childPid: ready["childPid"] as number };
  };
  const control = async (path: string, body: object = {}) => {
    const response = await fetch(`${origin}/api/lab/runs/${run.runId}/${path}`, { method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin, Cookie: cookie }, body: JSON.stringify(body) });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  const controls = async () => (await (await fetch(`${origin}/api/lab/runs/${run.runId}/controls`, { headers: { Cookie: cookie } })).json()) as {
    checkpoints: { actor: string; name: string; generation: number; reachedAt: string; releasedAt: string | null }[];
    commands: { command: string; state: string }[];
    processExits: { data: Record<string, number | string | null>; occurredAt: string }[];
  };
  const buy = async (args: string[] = []) => {
    const buyer = startService(BUYER_MAIN, buyerEnv, ["purchase", "--run", run.runId, ...args]);
    running.push(buyer);
    const exit = await buyer.exited;
    expect(exit, buyer.output()).toEqual({ code: 0, signal: null });
    return { pid: buyer.child.pid!, result: JSON.parse(buyer.output().split(/\r?\n/).find(line => line.startsWith("{"))!) as Record<string, unknown> };
  };
  const one = async <T extends Record<string, unknown>>(sql: string, values: unknown[] = []) => (await pool.query<T>(sql, values)).rows[0]!;
  const order = (orderId: string) => one<{ state: string; payment_state: string; payment_id: string; generation: number | null; sha256: string | null; result_at: Date | null; attempts: string }>(
    `SELECT o.state, p.state AS payment_state, p.id AS payment_id, r.generation, r.sha256, r.created_at AS result_at,
       (SELECT string_agg(a.generation || ':' || a.state, ',' ORDER BY a.generation) FROM app.job_attempts a WHERE a.order_id = o.id) AS attempts
     FROM app.orders o JOIN app.payments p ON p.order_id = o.id LEFT JOIN app.results r ON r.order_id = o.id WHERE o.id = $1`, [orderId]);
  const totals = () => one<{ orders: number; payments: number; settlements: number; outbox: number; results: number; published: number }>(
    `SELECT (SELECT count(*)::int FROM app.orders) AS orders, (SELECT count(*)::int FROM app.payments) AS payments,
       (SELECT count(*)::int FROM app.simulated_settlements) AS settlements, (SELECT count(*)::int FROM app.admission_outbox) AS outbox,
       (SELECT count(*)::int FROM app.results) AS results, (SELECT count(*)::int FROM app.events WHERE event_type = 'result.published') AS published`);
  const refusals = async (reason: string) => (await one<{ n: number }>(
    "SELECT count(*)::int AS n FROM app.events WHERE run_id = $1 AND event_type = 'scenario.refused' AND safe_payload->>'reason' = $2", [run.runId, reason])).n;
  const readResult = async (orderId: string) => {
    const response = await fetch(`${origin}/api/orders/${orderId}/result`, { headers: { Authorization: `Bearer ${BUYER_TOKEN}` } });
    await response.arrayBuffer();
    return { status: response.status, etag: response.headers.get("etag") };
  };
  const journal = () => readBuyerJournal(stateDir, run.runId);
  const close = async () => {
    for (const service of [services.api, services.worker]) if (service && service.child.exitCode === null && service.child.signalCode === null) await service.stop();
    await pool.end();
  };
  return { runId: run.runId, origin, pool, services, cookie: () => cookie, startAll, control, controls, buy, one, order, totals, refusals, readResult, journal, close,
    secrets: () => [BUYER_TOKEN, OPERATOR_CODE, db.runtime.password, cookie.split("=")[1] ?? "", journal()?.authorization ?? ""].filter(value => value.length >= 16) };
}

/** F3 core: arm the kill at worker_after_claim, purchase, and wait for the supervisor's recorded exit. */
async function crashAtClaim(lab: Lab, childPid: number) {
  expect((await lab.control("scenarios/crash-worker", { checkpoint: "worker_after_claim" })).status).toBe(202);
  const bought = await lab.buy();
  const orderId = bought.result["orderId"] as string;
  await waitFor(async () => (await lab.controls()).processExits.length === 1, "the supervisor to record the child's exit", 30_000);
  const state = await lab.controls();
  const exit = state.processExits[0]!;
  const barrier = state.checkpoints.find(row => row.name === "worker_after_claim")!;
  const afterKill = { order: await lab.order(orderId), totals: await lab.totals() };
  const secondRelease = await lab.control("checkpoints/worker_after_claim/release");
  return { bought, orderId, exit, barrier, afterKill, secondRelease, childPid };
}

describe("M4 scenario controls F1-F4 (real processes, real PostgreSQL)", () => {
  it("F1: the response is dropped after the admission committed; the buyer recovers the same order and one settlement", async () => {
    const lab = await startLab("f1");
    try {
      await lab.startAll();
      // The control surface's guards, before anything is armed.
      const url = `${lab.origin}/api/lab/runs/${lab.runId}/scenarios/drop-response`;
      const post = async (headers: Record<string, string>, body: string) => (await fetch(url, { method: "POST", headers, body })).status;
      const session = lab.cookie();
      const guards = {
        noSession: await post({ "Content-Type": "application/json", Origin: lab.origin }, "{}"),
        buyerRole: await post({ "Content-Type": "application/json", Authorization: `Bearer ${BUYER_TOKEN}` }, "{}"),
        foreignOrigin: await post({ "Content-Type": "application/json", Origin: "http://evil.example", Cookie: session }, "{}"),
        notJson: await post({ "Content-Type": "text/plain", Origin: lab.origin, Cookie: session }, "{}"),
        unknownField: await post({ "Content-Type": "application/json", Origin: lab.origin, Cookie: session }, JSON.stringify({ command: "rm" })),
        oversized: await post({ "Content-Type": "application/json", Origin: lab.origin, Cookie: session }, JSON.stringify({ pad: "x".repeat(20 * 1024) })),
        // fetch replaces Host; node:http sends the forged one.
        foreignHost: await new Promise<number>((done, fail) => {
          const sent = request(url, { method: "POST", headers: { "Content-Type": "application/json", Origin: lab.origin, Cookie: session, Host: "evil.example" } }, response => {
            response.resume();
            done(response.statusCode ?? 0);
          });
          sent.on("error", fail);
          sent.end("{}");
        }),
      };
      // M5 (ADR-059): the live dashboard calls the controls from one lazily loaded chunk; no other asset names them.
      const withControls = readdirSync(join(DEFAULT_WEB_DIST_DIR, "assets"))
        .filter(file => { const text = readFileSync(join(DEFAULT_WEB_DIST_DIR, "assets", file), "utf8"); return text.includes("/api/lab") || text.includes("drop-response"); });
      expect((await lab.control("scenarios/drop-response")).status).toBe(202);
      expect((await lab.control("scenarios/drop-response")).body).toEqual({ error: "control_already_armed" });
      const started = Date.now();
      const purchase = lab.buy();
      await waitFor(async () => (await lab.controls()).checkpoints.some(row => row.name === "after_admission_commit_before_http_response"), "the API to park at its barrier", 20_000);
      const parkedOrder = await lab.one<{ id: string }>("SELECT id FROM app.orders WHERE run_id = $1", [lab.runId]);
      const atBarrier = { order: await lab.order(parkedOrder.id), totals: await lab.totals() };
      const release = await lab.control("checkpoints/after_admission_commit_before_http_response/release");
      const releaseAgain = await lab.control("checkpoints/after_admission_commit_before_http_response/release");
      const bought = await purchase;
      const orderId = bought.result["orderId"] as string;
      await lab.services.api.waitForEvent("lab_response_dropped", 10_000);
      await waitFor(async () => (await lab.order(orderId)).state === "COMPLETED", "the report to complete", 60_000);
      const completedMs = Date.now() - started;
      const again = await lab.buy();
      const final = { order: await lab.order(orderId), totals: await lab.totals(), result: await lab.readResult(orderId) };
      const traced = await exportScenarioTrace(lab, "F1");
      const checks: Checks = {
        trace_exported_valid: traced.status === 200 && traced.valid,
        admission_committed_before_drop: atBarrier.order.payment_state === "SETTLED" && atBarrier.totals.outbox === 1,
        barrier_released_once: release.status === 200 && releaseAgain.status === 409 && releaseAgain.body["error"] === "checkpoint_already_released",
        second_release_recorded: (await lab.refusals("checkpoint_already_released")) === 1,
        client_observed_disconnect: bought.result["recovered"] === true && bought.result["state"] === "admitted",
        same_order_recovered: again.result["orderId"] === orderId && again.result["recovered"] === true,
        report_completed: final.order.sha256 === GOLDEN_SHA && final.result.status === 200 && final.result.etag === `"sha256-${GOLDEN_SHA}"`,
        buyer_paid_once: typeof lab.journal()?.authorization === "string" && final.totals.payments === 1,
        controls_guarded: guards.noSession === 401 && guards.buyerRole === 401 && guards.foreignOrigin === 403 && guards.notJson === 400
          && guards.unknownField === 400 && guards.oversized === 400 && guards.foreignHost === 400,
        controls_only_in_live_lab_chunk: withControls.length === 1 && /^lab-controls-[A-Za-z0-9_-]+\.js$/.test(withControls[0]!),
        one_credited_settlement: final.totals.settlements === 1 && final.totals.orders === 1 && final.totals.results === 1,
      };
      const summary = exportSummary(lab, "F1", { title: "Response dropped after committed admission",
        ids: { runId: lab.runId, orderId, paymentId: final.order.payment_id }, durationsMs: { purchaseToCompleted: completedMs },
        observed: { orderStateAtBarrier: atBarrier.order.state, paymentStateAtBarrier: atBarrier.order.payment_state, releaseStatus: release.status,
          secondReleaseStatus: releaseAgain.status, guardStatuses: guards, firstBuyerRecovered: bought.result["recovered"] as boolean, resultSha256: final.order.sha256 ?? "" }, checks });
      expect(checks).toEqual(Object.fromEntries(Object.keys(checks).map(key => [key, true])));
      expect(summary.outcome).toBe("passed");
    } finally {
      await lab.close();
    }
  }, 180_000);

  it("F2: two concurrent copies of one journaled authorization give one order, one binding and one published report", async () => {
    const lab = await startLab("f2");
    try {
      await lab.startAll();
      // Every lab mutation is the operator's: the buyer bearer is refused on each (with or without
      // Origin), so is the operator session without the local Origin; the old buyer claim path is gone.
      const mutations = ["scenarios/drop-response", "scenarios/duplicate-purchase", "scenarios/crash-worker", "scenarios/restart-recover",
        "commands/duplicate-purchase/consume", "checkpoints/worker_after_claim/release"];
      const send = async (path: string, headers: Record<string, string>) => (await fetch(`${lab.origin}/api/lab/runs/${lab.runId}/${path}`,
        { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: "{}" })).status;
      const refusedMutations: Record<string, number[]> = {};
      for (const path of mutations) {
        refusedMutations[path.replace(/[^a-z]+(.)/g, (_m, c: string) => c.toUpperCase())] = [
          await send(path, { Authorization: `Bearer ${BUYER_TOKEN}` }),
          await send(path, { Authorization: `Bearer ${BUYER_TOKEN}`, Origin: lab.origin }),
          await send(path, { Cookie: lab.cookie() }),
        ];
      }
      const oldClaim = await send("commands/duplicate-purchase/claim", { Authorization: `Bearer ${BUYER_TOKEN}` });
      const commandsAfterProbes = (await lab.controls()).commands.length;
      const unarmed = await lab.control("commands/duplicate-purchase/consume");
      expect((await lab.control("scenarios/duplicate-purchase")).status).toBe(202);
      const consumed = await lab.control("commands/duplicate-purchase/consume");
      const reconsume = await lab.control("commands/duplicate-purchase/consume");
      const started = Date.now();
      const bought = await lab.buy(["--lab-duplicate"]);
      const copies = bought.result["copies"] as { orderId: string; paymentState: string | null }[];
      const orderId = bought.result["orderId"] as string;
      await waitFor(async () => (await lab.order(orderId)).state === "COMPLETED", "the report to complete", 60_000);
      const completedMs = Date.now() - started;
      const final = { order: await lab.order(orderId), totals: await lab.totals(), result: await lab.readResult(orderId) };
      const bindings = await lab.one<{ n: number }>("SELECT count(DISTINCT (nonce, payer))::int AS n FROM app.payments");
      const traced = await exportScenarioTrace(lab, "F2");
      const checks: Checks = {
        trace_exported_valid: traced.status === 200 && traced.valid,
        buyer_and_originless_mutations_refused: Object.values(refusedMutations).every(([bearer, bearerWithOrigin, noOrigin]) =>
          bearer === 401 && bearerWithOrigin === 401 && noOrigin === 403) && commandsAfterProbes === 0,
        buyer_claim_route_absent: oldClaim === 404,
        unarmed_consume_refused: unarmed.status === 409 && unarmed.body["error"] === "control_not_armed",
        operator_consumed_once: consumed.status === 202 && reconsume.status === 409 && (await lab.refusals("control_not_armed")) === 2,
        two_copies_sent: Array.isArray(copies) && copies.length === 2,
        same_order: copies.every(copy => copy.orderId === orderId) && final.totals.orders === 1,
        one_payment_binding: final.totals.payments === 1 && bindings.n === 1 && final.totals.settlements === 1,
        one_published_report: final.totals.results === 1 && final.totals.published === 1 && final.order.sha256 === GOLDEN_SHA,
      };
      const summary = exportSummary(lab, "F2", { title: "Concurrent duplicate submission of one buyer intent and authorization",
        ids: { runId: lab.runId, orderId, paymentId: final.order.payment_id }, durationsMs: { purchaseToCompleted: completedMs },
        observed: { copyPaymentStates: copies.map(copy => copy.paymentState ?? "none"), refusedMutationStatuses: refusedMutations,
          oldClaimStatus: oldClaim, unarmedConsumeStatus: unarmed.status, consumeStatus: consumed.status, secondConsumeStatus: reconsume.status,
          resultStatus: final.result.status, attempts: final.order.attempts }, checks });
      expect(checks).toEqual(Object.fromEntries(Object.keys(checks).map(key => [key, true])));
      expect(summary.outcome).toBe("passed");
    } finally {
      await lab.close();
    }
  }, 180_000);

  it("F3 then F4: the supervisor kills the child at worker_after_claim; a new child recovers through the durable queue", async () => {
    const lab = await startLab("f3");
    try {
      const pids = await lab.startAll();
      const crash = await crashAtClaim(lab, pids.childPid);
      const { exit, afterKill, orderId } = crash;
      const t3 = await exportScenarioTrace(lab, "F3");
      const f3: Checks = {
        trace_records_exit_without_result: t3.valid && t3.first("worker.process_exited") !== undefined && t3.first("result.published") === undefined,
        killed_at_named_checkpoint: exit.data["checkpoint"] === "worker_after_claim" && crash.barrier.actor === "worker",
        actual_child_exit_recorded: exit.data["childPid"] === pids.childPid && (exit.data["exitSignal"] !== null || (exit.data["exitCode"] ?? 0) !== 0),
        child_process_gone: !alive(pids.childPid),
        supervisor_alive: alive(pids.workerPid),
        no_final_result: afterKill.totals.results === 0 && afterKill.order.state === "RUNNING" && afterKill.order.attempts === "1:RUNNING",
        payment_still_settled: afterKill.order.payment_state === "SETTLED",
        barrier_consumed_by_kill: crash.secondRelease.status === 409 && crash.secondRelease.body["error"] === "checkpoint_already_released",
      };
      exportSummary(lab, "F3", { title: "Worker child killed at worker_after_claim",
        ids: { runId: lab.runId, orderId, paymentId: afterKill.order.payment_id }, durationsMs: {},
        observed: { childPid: pids.childPid, childSequence: exit.data["childSequence"] as number, generation: exit.data["generation"] as number,
          exitCode: exit.data["exitCode"] ?? null, exitSignal: exit.data["exitSignal"] ?? null, orderState: afterKill.order.state, attempts: afterKill.order.attempts }, checks: f3 });
      expect(f3).toEqual(Object.fromEntries(Object.keys(f3).map(key => [key, true])));

      // F4 pass 1: restart_recover starts a new child; pg-boss retries the heartbeat-lost job; a newer generation publishes.
      const restart = await lab.control("scenarios/restart-recover");
      await waitFor(async () => (await lab.order(orderId)).state === "COMPLETED", "the recovered report", 60_000);
      const final = { order: await lab.order(orderId), totals: await lab.totals(), result: await lab.readResult(orderId), state: await lab.controls() };
      const started = await lab.services.worker.waitForEvent("lab_child_started", 5_000);
      const recoveryMs = final.order.result_at!.getTime() - new Date(exit.data["observedAt"] as string).getTime();
      const newChild = (await lab.one<{ pid: number }>(
        "SELECT (safe_payload->>'childPid')::int AS pid FROM app.events WHERE run_id = $1 AND event_type = 'scenario.applied' AND safe_payload->>'control' = 'restart_recover'", [lab.runId])).pid;
      const t4 = await exportScenarioTrace(lab, "F4-restart-worker");
      const f4: Checks = {
        trace_exit_precedes_publication: t4.valid && (t4.first("worker.process_exited") ?? Infinity) < (t4.first("result.published") ?? -1),
        restart_accepted: restart.status === 202 && final.state.commands.some(row => row.command === "restart_recover" && row.state === "APPLIED"),
        new_child_started: started["childSequence"] === 2 && newChild !== pids.childPid && alive(newChild),
        newer_generation_published: (final.order.generation ?? 0) > (exit.data["generation"] as number) && final.order.attempts === "1:ABANDONED,2:SUCCEEDED",
        expected_report: final.order.sha256 === GOLDEN_SHA && final.result.status === 200,
        one_result_one_settlement: final.totals.results === 1 && final.totals.payments === 1 && final.totals.settlements === 1,
        recovered_within_bound: recoveryMs > 0 && recoveryMs <= RECOVERY_BOUND_MS,
      };
      exportSummary(lab, "F4-restart-worker", { title: "New worker child recovers through the durable queue",
        ids: { runId: lab.runId, orderId, paymentId: final.order.payment_id }, durationsMs: { killToPublished: recoveryMs, recoveryBound: RECOVERY_BOUND_MS },
        observed: { killedChildPid: pids.childPid, newChildPid: newChild, publishedGeneration: final.order.generation ?? 0, attempts: final.order.attempts,
          resultSha256: final.order.sha256 ?? "" }, checks: f4 });
      expect(f4).toEqual(Object.fromEntries(Object.keys(f4).map(key => [key, true])));
    } finally {
      await lab.close();
    }
  }, 240_000);

  it("F4 pass 2: after the kill, a full API and worker restart on the retained database and buyer state publishes the report", async () => {
    const lab = await startLab("f4");
    try {
      const first = await lab.startAll();
      const crash = await crashAtClaim(lab, first.childPid);
      expect(crash.afterKill.totals.results).toBe(0);
      expect(crash.exit.data["childPid"]).toBe(first.childPid);
      await lab.services.api.stop();
      await lab.services.worker.stop();
      const second = await lab.startAll();
      await waitFor(async () => (await lab.order(crash.orderId)).state === "COMPLETED", "the recovered report after the restart", 60_000);
      const again = await lab.buy();
      const final = { order: await lab.order(crash.orderId), totals: await lab.totals(), result: await lab.readResult(crash.orderId) };
      const recoveryMs = final.order.result_at!.getTime() - new Date(crash.exit.data["observedAt"] as string).getTime();
      const traced = await exportScenarioTrace(lab, "F4-full-restart");
      const checks: Checks = {
        trace_exit_precedes_publication: traced.valid && (traced.first("worker.process_exited") ?? Infinity) < (traced.first("result.published") ?? -1),
        killed_before_restart: crash.exit.data["checkpoint"] === "worker_after_claim" && crash.afterKill.totals.results === 0 && crash.afterKill.order.payment_state === "SETTLED",
        services_restarted: second.apiPid !== first.apiPid && second.workerPid !== first.workerPid && second.childPid !== first.childPid,
        newer_generation_published: (final.order.generation ?? 0) > (crash.exit.data["generation"] as number) && final.order.attempts === "1:ABANDONED,2:SUCCEEDED",
        expected_report: final.order.sha256 === GOLDEN_SHA && final.result.status === 200,
        buyer_recovered_same_order: again.result["orderId"] === crash.orderId && again.result["recovered"] === true && again.result["executionState"] === "COMPLETED",
        one_result_one_settlement: final.totals.results === 1 && final.totals.payments === 1 && final.totals.settlements === 1 && final.totals.orders === 1,
        recovered_within_bound: recoveryMs > 0 && recoveryMs <= RECOVERY_BOUND_MS + 30_000,
      };
      const summary = exportSummary(lab, "F4-full-restart", { title: "Full API and worker restart with retained volumes",
        ids: { runId: lab.runId, orderId: crash.orderId, paymentId: final.order.payment_id }, durationsMs: { killToPublished: recoveryMs, recoveryBound: RECOVERY_BOUND_MS + 30_000 },
        observed: { killedChildPid: first.childPid, exitCode: crash.exit.data["exitCode"] ?? null, exitSignal: crash.exit.data["exitSignal"] ?? null,
          firstApiPid: first.apiPid, secondApiPid: second.apiPid, firstWorkerPid: first.workerPid, secondWorkerPid: second.workerPid,
          publishedGeneration: final.order.generation ?? 0, attempts: final.order.attempts }, checks });
      expect(checks).toEqual(Object.fromEntries(Object.keys(checks).map(key => [key, true])));
      expect(summary.outcome).toBe("passed");
    } finally {
      await lab.close();
    }
  }, 240_000);
});
