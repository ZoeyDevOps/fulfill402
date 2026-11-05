import { fork, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { DATASET_SHA256, type OrderInput } from "@fulfill402/contracts";
import { createEvidenceLog } from "@fulfill402/contracts/evidence";
import { createPool, createRun, openReportQueue, readEvents, type ReportQueue } from "@fulfill402/db";
import { createGate, createMigratedTestDatabase, waitFor, type TestDatabase } from "@fulfill402/db/testing";
import { createSimulatedAdapter, createSimulatedAuthorization } from "@fulfill402/payments";
import { loadDatasetFixture } from "@fulfill402/runtime";
import { secretFiles } from "@fulfill402/runtime/testing";
import { startConsumer } from "../../../worker/src/consumer.ts";
import { dispatchOutbox } from "../../../worker/src/dispatcher.ts";
import { Executor, ExhaustionSweeper, type ExecutorHooks } from "../../../worker/src/executor.ts";
import { PurchaseService, type PurchaseHooks } from "../../src/purchase.ts";

const GOLDEN = readFileSync(new URL("../../../../fixtures/expected-report.json", import.meta.url), "utf8");
const GOLDEN_SHA = readFileSync(new URL("../../../../fixtures/expected-report.sha256", import.meta.url), "utf8").trim().split(/\s+/)[0]!;
const CHILD = fileURLToPath(new URL("../../../worker/test/support/consumer-child.ts", import.meta.url));
const dataset = loadDatasetFixture().bytes;
const evidence = createEvidenceLog("m3a-execution");

let db: TestDatabase;
let pool: ReturnType<typeof createPool>;
let input: OrderInput;
let purchaseHooks: PurchaseHooks;
let service: PurchaseService;
let execHooks: ExecutorHooks;
let queues: ReportQueue[];
let children: ChildProcess[];
let cleanups: (() => void)[];
let stops: (() => Promise<void>)[];
let keyCounter = 0;

beforeEach(async () => {
  db = await createMigratedTestDatabase();
  pool = createPool(db.runtime, { applicationName: "m3a-tests", max: 10 });
  purchaseHooks = {};
  execHooks = {};
  queues = [];
  children = [];
  cleanups = [];
  stops = [];
  service = new PurchaseService({ pool, adapter: createSimulatedAdapter(pool), publicOrigin: "http://127.0.0.1:3402", hooks: purchaseHooks });
  const run = await createRun(pool, { paymentMode: "simulated", fixtureHash: DATASET_SHA256 });
  input = { runId: run.runId, jobType: "csv-report-v1", datasetVersion: "synthetic-sales-v1", fixtureHash: DATASET_SHA256 };
});
afterEach(async () => {
  for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  for (const stop of stops) await stop();
  for (const queue of queues) await queue.stop();
  cleanups.forEach(cleanup => cleanup());
  await pool.end();
  await db.drop();
});
afterAll(() => evidence.flush());

/** The fenced executor; its hooks delegate to the test's current `execHooks`. */
function executor(options: { failing?: boolean } = {}): Executor {
  return new Executor({
    pool,
    dataset,
    hooks: {
      beforeClaimCommit: delivery => execHooks.beforeClaimCommit?.(delivery),
      atCheckpoint: async (name, claim) => execHooks.atCheckpoint?.(name, claim),
    },
    ...(options.failing ? { compute: () => { throw new Error("injected report failure"); } } : {}),
  });
}
/** A real pg-boss handle on the test database, supervising like the worker host does. */
async function openQueue(): Promise<ReportQueue> {
  const queue = await openReportQueue(db.runtime, "m3a-tests", { supervise: true });
  queues.push(queue);
  return queue;
}
async function consume(queue: ReportQueue, exec: Executor): Promise<void> {
  await queue.consume(async delivery => {
    await exec.deliver(delivery);
  });
}
/** Creates and pays one order through the real purchase service: QUEUED, SETTLED, one outbox row. */
async function admitted(): Promise<string> {
  keyCounter += 1;
  const order = (await service.create(input, `m3a-order-key-${String(keyCounter).padStart(6, "0")}`)).body;
  const paid = await service.purchase(order.orderId, input, createSimulatedAuthorization(order.quote));
  expect(paid.body).toMatchObject({ paymentState: "SETTLED", executionState: "QUEUED" });
  return order.orderId;
}
const one = async <T = Record<string, unknown>>(sql: string, values: unknown[] = []): Promise<T> => (await pool.query(sql, values)).rows[0] as T;
const outboxOf = async (orderId: string): Promise<string> => (await one<{ id: string }>("SELECT id FROM app.admission_outbox WHERE order_id = $1", [orderId])).id;
async function snapshot(orderId: string) {
  return one<{ state: string; generation: number; payment: string | null; results: number; attempts: string }>(
    `SELECT o.state, o.current_generation AS generation, p.state AS payment,
            (SELECT count(*)::int FROM app.results r WHERE r.order_id = o.id) AS results,
            (SELECT coalesce(string_agg(a.generation || ':' || a.state, ',' ORDER BY a.generation), '') FROM app.job_attempts a WHERE a.order_id = o.id) AS attempts
       FROM app.orders o LEFT JOIN app.payments p ON p.order_id = o.id WHERE o.id = $1`,
    [orderId],
  );
}
async function events() {
  return (await readEvents(pool, input.runId, 0, 500)).events;
}
const count = async (type: string): Promise<number> => (await events()).filter(event => event.eventType === type).length;
const stateIs = (queue: ReportQueue, id: string, state: string) => async () => (await queue.notificationState(id)) === state;
const orderIs = (orderId: string, state: string) => async () => (await snapshot(orderId)).state === state;
const resultOf = (orderId: string) =>
  one<{ generation: number; canonical_json_text: string; sha256: string; created_at: Date }>(
    "SELECT generation, canonical_json_text, sha256, created_at FROM app.results WHERE order_id = $1",
    [orderId],
  );

describe("outbox dispatch to pg-boss", () => {
  it("T05: a crash after paid admission, before publication, is resumed from the outbox under the row's id", async () => {
    const orderId = await admitted();
    const id = await outboxOf(orderId);
    const queue = await openQueue();
    const crash = { beforePublish: async () => { throw new Error("process died before publication"); } };
    await expect(dispatchOutbox({ pool, queue, hooks: crash, leaseMs: 0 })).rejects.toThrow("process died");
    expect(await queue.notificationState(id)).toBe("missing");
    expect(await one("SELECT state, dispatch_attempts FROM app.admission_outbox WHERE id = $1", [id])).toEqual({ state: "PENDING", dispatch_attempts: 1 });
    expect(await count("queue.notification_published")).toBe(0);

    expect(await dispatchOutbox({ pool, queue })).toEqual({ delivered: 1, failed: 0 });
    expect(await queue.notificationState(id)).toBe("created");
    expect(await one("SELECT state, dispatch_attempts FROM app.admission_outbox WHERE id = $1", [id])).toEqual({ state: "DELIVERED", dispatch_attempts: 2 });
    expect(await count("queue.notification_published")).toBe(1);
    expect(await dispatchOutbox({ pool, queue })).toEqual({ delivered: 0, failed: 0 });
  });

  it("records a failed publication and backs off without acknowledging", async () => {
    const orderId = await admitted();
    const id = await outboxOf(orderId);
    const down = { publish: async () => { throw new Error("queue unavailable"); } };
    expect(await dispatchOutbox({ pool, queue: down })).toEqual({ delivered: 0, failed: 1 });
    expect(await one("SELECT state, last_error_code, next_attempt_at > now() AS later FROM app.admission_outbox WHERE id = $1", [id])).toEqual({ state: "PENDING", last_error_code: "queue_publish_failed", later: true });
    expect(await dispatchOutbox({ pool, queue: down })).toEqual({ delivered: 0, failed: 0 });
  });

  it("T06: a crash after publication, before acknowledgement, adds no job, and a duplicate notification cannot publish again", async () => {
    const orderId = await admitted();
    const id = await outboxOf(orderId);
    const queue = await openQueue();
    const crash = { afterPublishBeforeAcknowledge: async () => { throw new Error("process died after publication"); } };
    await expect(dispatchOutbox({ pool, queue, hooks: crash, leaseMs: 0 })).rejects.toThrow("process died");
    expect(await queue.notificationState(id)).toBe("created");
    expect(await one("SELECT state FROM app.admission_outbox WHERE id = $1", [id])).toEqual({ state: "PENDING" });
    expect(await queue.publish(id, orderId)).toBe(false);
    expect(await dispatchOutbox({ pool, queue })).toEqual({ delivered: 1, failed: 0 });
    expect(await one("SELECT state FROM app.admission_outbox WHERE id = $1", [id])).toEqual({ state: "DELIVERED" });

    const exec = executor();
    await consume(queue, exec);
    await waitFor(orderIs(orderId, "COMPLETED"), "completion", 20_000);
    expect(await exec.deliver({ notificationId: id, orderId, retryCount: 0, retryLimit: 2 })).toEqual({ kind: "already_completed" });
    expect(await snapshot(orderId)).toMatchObject({ state: "COMPLETED", payment: "SETTLED", generation: 1, results: 1, attempts: "1:SUCCEEDED" });
    expect(await count("result.published")).toBe(1);
    await waitFor(stateIs(queue, id, "completed"), "job completion");
  });
});

describe("generations and fenced publication", () => {
  it("T09: a completed order that receives another queue delivery keeps its result, hash and generation", async () => {
    const orderId = await admitted();
    const queue = await openQueue();
    await dispatchOutbox({ pool, queue });
    await consume(queue, executor());
    await waitFor(orderIs(orderId, "COMPLETED"), "completion", 20_000);
    const stored = await resultOf(orderId);
    expect(stored).toMatchObject({ generation: 1, canonical_json_text: GOLDEN, sha256: GOLDEN_SHA });

    const duplicate = randomUUID();
    expect(await queue.publish(duplicate, orderId)).toBe(true);
    await waitFor(stateIs(queue, duplicate, "completed"), "the duplicate delivery", 20_000);
    expect(await resultOf(orderId)).toEqual(stored);
    expect(await snapshot(orderId)).toMatchObject({ state: "COMPLETED", generation: 1, results: 1, attempts: "1:SUCCEEDED" });
    expect(await count("result.published")).toBe(1);
  });

  it("T08: an older generation released after a newer one published is rejected", async () => {
    const orderId = await admitted();
    const id = await outboxOf(orderId);
    const reached = createGate();
    const release = createGate();
    execHooks.atCheckpoint = async (name, claim) => {
      if (name === "worker_before_result_commit" && claim.generation === 1) {
        reached.open();
        await release.opened;
      }
    };
    const exec = executor();
    const older = exec.deliver({ notificationId: id, orderId, retryCount: 0, retryLimit: 2 });
    await reached.opened;
    expect(await exec.deliver({ notificationId: randomUUID(), orderId, retryCount: 0, retryLimit: 2 })).toMatchObject({ kind: "published", generation: 2 });
    release.open();
    expect(await older).toEqual({ kind: "already_completed" });
    expect(await snapshot(orderId)).toMatchObject({ state: "COMPLETED", generation: 2, results: 1, attempts: "1:ABANDONED,2:SUCCEEDED" });
    expect(await resultOf(orderId)).toMatchObject({ generation: 2, canonical_json_text: GOLDEN });
    expect(await count("worker.stale_completion_rejected")).toBe(1);
  });

  it("an order whose payment is not SETTLED never starts work, whatever a notification says", async () => {
    purchaseHooks.beforeAdmissionCommit = () => {
      throw new Error("admission aborted");
    };
    keyCounter += 1;
    const order = (await service.create(input, `m3a-order-key-${String(keyCounter).padStart(6, "0")}`)).body;
    await service.purchase(order.orderId, input, createSimulatedAuthorization(order.quote)).catch(() => undefined);
    const before = await snapshot(order.orderId);
    expect(before.payment).not.toBe("SETTLED");
    expect(before).toMatchObject({ generation: 0, results: 0, attempts: "" });
    const queue = await openQueue();
    await consume(queue, executor());
    const forged = randomUUID();
    await queue.publish(forged, order.orderId);
    await waitFor(stateIs(queue, forged, "completed"), "the forged delivery", 20_000);
    expect(await executor().deliver({ notificationId: randomUUID(), orderId: order.orderId, retryCount: 0, retryLimit: 2 })).toEqual({ kind: "not_executable", state: before.state });
    expect(await snapshot(order.orderId)).toEqual(before);
    expect(await count("worker.attempt_claimed")).toBe(0);
  });

  it("the worker consumer executes every delivery even when no outcome observer is passed", async () => {
    const orderId = await admitted();
    const id = await outboxOf(orderId);
    const queue = await openQueue();
    await dispatchOutbox({ pool, queue });
    // The production consumer, started as a caller without an onOutcome observer would start it.
    const consumer = await startConsumer({ db: db.runtime, dataset, applicationName: "m3a-consumer-test" });
    stops.push(() => consumer.stop());
    await waitFor(stateIs(queue, id, "completed"), "the notification to be handled", 20_000);
    // A handled notification means an executed order: the job completes only after publication.
    expect(await snapshot(orderId)).toMatchObject({ state: "COMPLETED", payment: "SETTLED", generation: 1, results: 1, attempts: "1:SUCCEEDED" });
    expect(await resultOf(orderId)).toMatchObject({ generation: 1, canonical_json_text: GOLDEN, sha256: GOLDEN_SHA });
  });
});

describe("exhaustion", () => {
  it("T17: exhausted attempts end FAILED with the payment still SETTLED; later deliveries execute nothing", async () => {
    const orderId = await admitted();
    const id = await outboxOf(orderId);
    const queue = await openQueue();
    await dispatchOutbox({ pool, queue });
    const exec = executor({ failing: true });
    await consume(queue, exec);
    await waitFor(orderIs(orderId, "FAILED"), "the last attempt", 30_000);
    await waitFor(stateIs(queue, id, "failed"), "the job to fail", 10_000);
    expect(await snapshot(orderId)).toMatchObject({ state: "FAILED", payment: "SETTLED", generation: 3, results: 0, attempts: "1:FAILED,2:FAILED,3:FAILED" });
    expect(await count("worker.attempt_failed")).toBe(3);
    expect(await count("order.failed")).toBe(1);
    expect(await new ExhaustionSweeper({ pool, queue }).pass()).toEqual([]);
    expect(await exec.deliver({ notificationId: randomUUID(), orderId, retryCount: 0, retryLimit: 2 })).toEqual({ kind: "not_executable", state: "FAILED" });
    expect(await snapshot(orderId)).toMatchObject({ state: "FAILED", generation: 3, results: 0 });
  });

  it("D4: a real pg-boss job exhausted before any claim committed fails its paid QUEUED order under the lock", async () => {
    const orderId = await admitted();
    const id = await outboxOf(orderId);
    const queue = await openQueue();
    await dispatchOutbox({ pool, queue });
    const sweeper = new ExhaustionSweeper({ pool, queue });
    // A job that is merely waiting is never treated as exhausted.
    expect(await queue.notificationState(id)).toBe("created");
    expect(await sweeper.pass()).toEqual([]);

    let deliveries = 0;
    execHooks.beforeClaimCommit = () => {
      deliveries += 1;
      throw new Error("claim transaction lost");
    };
    const exec = executor();
    await consume(queue, exec);
    await waitFor(stateIs(queue, id, "failed"), "the job to exhaust its retries", 30_000);
    expect(deliveries).toBe(3);
    // The stranded state: paid, QUEUED at generation 0, outbox DELIVERED, job failed, nothing claimed.
    expect(await snapshot(orderId)).toMatchObject({ state: "QUEUED", payment: "SETTLED", generation: 0, results: 0, attempts: "" });
    expect(await one("SELECT state FROM app.admission_outbox WHERE id = $1", [id])).toEqual({ state: "DELIVERED" });

    expect(await sweeper.pass()).toEqual([{ orderId, outcome: "failed_before_claim" }]);
    expect(await snapshot(orderId)).toMatchObject({ state: "FAILED", payment: "SETTLED", generation: 0, results: 0, attempts: "" });
    const failed = (await events()).filter(event => event.eventType === "order.failed").map(event => event.data);
    expect(failed).toEqual([{ executionState: "FAILED", paymentState: "SETTLED", reason: "queue_exhausted_before_claim" }]);
    expect(await sweeper.pass()).toEqual([]);
    delete execHooks.beforeClaimCommit;
    expect(await exec.deliver({ notificationId: randomUUID(), orderId, retryCount: 0, retryLimit: 2 })).toEqual({ kind: "not_executable", state: "FAILED" });
    expect(await count("order.failed")).toBe(1);
  });

  it("D5: an exhausted original notification cannot fail a newer generation paused before publication", async () => {
    const orderId = await admitted();
    const original = await outboxOf(orderId);
    const queue = await openQueue();
    await dispatchOutbox({ pool, queue });
    const duplicateReached = createGate();
    const releaseDuplicate = createGate();
    // The original's first delivery claims generation 1 and dies after the claim; its retries die before claiming.
    execHooks.beforeClaimCommit = delivery => {
      if (delivery.notificationId === original && delivery.retryCount > 0) throw new Error("died before the claim committed");
    };
    execHooks.atCheckpoint = async (name, claim) => {
      if (claim.delivery.notificationId === original) {
        if (name === "worker_after_claim") throw new Error("died after the claim");
      } else if (name === "worker_before_result_commit") {
        duplicateReached.open();
        await releaseDuplicate.opened;
      }
    };
    await consume(queue, executor());
    await waitFor(stateIs(queue, original, "failed"), "the original job to exhaust", 30_000);
    expect(await snapshot(orderId)).toMatchObject({ state: "RUNNING", generation: 1, attempts: "1:RUNNING" });

    // The sweep sees the exhausted original holding generation 1, then pauses before taking the lock...
    const observed = createGate();
    const resume = createGate();
    const sweep = new ExhaustionSweeper({ pool, queue, hooks: { afterObserve: async () => { observed.open(); await resume.opened; } } }).pass();
    await observed.opened;
    // ...while a newer duplicate notification claims generation 2 and pauses before publication.
    const duplicate = randomUUID();
    expect(await queue.publish(duplicate, orderId)).toBe(true);
    await duplicateReached.opened;
    expect(await snapshot(orderId)).toMatchObject({ state: "RUNNING", generation: 2, attempts: "1:ABANDONED,2:RUNNING" });
    resume.open();
    expect(await sweep).toEqual([{ orderId, outcome: "fenced" }]);
    // A fresh pass examines the job that holds generation 2, which is active.
    expect(await new ExhaustionSweeper({ pool, queue }).pass()).toEqual([]);
    expect(await snapshot(orderId)).toMatchObject({ state: "RUNNING", generation: 2 });

    releaseDuplicate.open();
    await waitFor(orderIs(orderId, "COMPLETED"), "the newer generation to publish", 20_000);
    expect(await snapshot(orderId)).toMatchObject({ state: "COMPLETED", payment: "SETTLED", generation: 2, results: 1, attempts: "1:ABANDONED,2:SUCCEEDED" });
    expect(await resultOf(orderId)).toMatchObject({ generation: 2, canonical_json_text: GOLDEN, sha256: GOLDEN_SHA });
    expect(await count("order.failed")).toBe(0);
  });

  it("pages through open orders by exact timestamps, so an exhausted order after a full batch of healthy ones is recovered", async () => {
    // Two older orders whose notifications are delivered but whose jobs are not failed (here: absent).
    const healthy = [await admitted(), await admitted()];
    const healthyJobs = [await outboxOf(healthy[0]!), await outboxOf(healthy[1]!)];
    expect(await dispatchOutbox({ pool, queue: { publish: async () => true } })).toEqual({ delivered: 2, failed: 0 });
    // The newest order's real pg-boss job is exhausted before any claim commits.
    const exhausted = await admitted();
    const exhaustedJob = await outboxOf(exhausted);
    const queue = await openQueue();
    expect(await dispatchOutbox({ pool, queue })).toEqual({ delivered: 1, failed: 0 });
    execHooks.beforeClaimCommit = () => {
      throw new Error("claim transaction lost");
    };
    await consume(queue, executor());
    await waitFor(stateIs(queue, exhaustedJob, "failed"), "the newest job to exhaust its retries", 30_000);
    // The stored times carry sub-millisecond digits, which a millisecond cursor would drop.
    expect(await one("SELECT bool_or(extract(microseconds FROM created_at)::bigint % 1000 <> 0) AS sub_ms FROM app.orders WHERE id = ANY($1::uuid[])", [healthy])).toEqual({ sub_ms: true });

    const examined: string[] = [];
    const sweeper = new ExhaustionSweeper({
      pool,
      batch: 1,
      queue: {
        notificationState: async id => {
          examined.push(id);
          return queue.notificationState(id);
        },
      },
    });
    expect(await sweeper.pass()).toEqual([]);
    expect(await sweeper.pass()).toEqual([]);
    expect(await sweeper.pass()).toEqual([{ orderId: exhausted, outcome: "failed_before_claim" }]);
    expect(examined).toEqual([...healthyJobs, exhaustedJob]);
    expect(await snapshot(exhausted)).toMatchObject({ state: "FAILED", payment: "SETTLED", generation: 0, results: 0 });
    // Past the last open order the walk starts again from the oldest.
    expect(await sweeper.pass()).toEqual([]);
    expect(await sweeper.pass()).toEqual([]);
    expect(examined).toEqual([...healthyJobs, exhaustedJob, healthyJobs[0]]);
  });
});

/** Resolves with the child's first message of `type`; rejects if the child exits first. */
function message(child: ChildProcess, type: string): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const onMessage = (value: unknown) => {
      if ((value as { type?: unknown })?.type !== type) return;
      cleanup();
      resolve(value as Record<string, unknown>);
    };
    const onExit = () => {
      cleanup();
      reject(new Error(`the child exited before sending ${type}`));
    };
    const cleanup = () => {
      child.off("message", onMessage);
      child.off("exit", onExit);
    };
    child.on("message", onMessage);
    child.on("exit", onExit);
  });
}

describe("T07: a worker process killed at a committed checkpoint (D6)", () => {
  it("records the real exit, then the queue redelivers to a newer generation that publishes exactly one canonical result", async () => {
    const orderId = await admitted();
    const id = await outboxOf(orderId);
    // This process only dispatches and supervises (like the worker host); children consume.
    const queue = await openQueue();
    await dispatchOutbox({ pool, queue });
    const secrets = secretFiles({ runtime: db.runtime.password });
    const scratch = mkdtempSync(join(tmpdir(), "f402-m3a-child-"));
    cleanups.push(() => secrets.remove(), () => rmSync(scratch, { recursive: true, force: true }));
    const start = (pauseAt?: string): ChildProcess => {
      const env: Record<string, string> = {
        DB_HOST: db.runtime.host,
        DB_PORT: String(db.runtime.port),
        DB_NAME: db.database,
        DB_USER: db.runtime.user,
        DB_PASSWORD_FILE: secrets.path("runtime"),
        WORKER_STATUS_FILE: join(scratch, "status.json"),
        LOG_LEVEL: "error",
        ...(process.env["SYSTEMROOT"] ? { SYSTEMROOT: process.env["SYSTEMROOT"] } : {}),
        ...(pauseAt ? { F402_TEST_PAUSE_AT: pauseAt } : {}),
      };
      const child = fork(CHILD, [], { execArgv: [], env, serialization: "json", stdio: ["ignore", "inherit", "inherit", "ipc"] });
      children.push(child);
      return child;
    };

    const first = start("worker_after_claim");
    const checkpoint = await message(first, "checkpoint");
    expect(checkpoint).toMatchObject({ name: "worker_after_claim", generation: 1, retryCount: 0 });
    // Committed claimed work: attempt RUNNING at the checkpoint, no result, payment settled, job held.
    expect(await snapshot(orderId)).toMatchObject({ state: "RUNNING", payment: "SETTLED", generation: 1, results: 0, attempts: "1:RUNNING" });
    expect(await one("SELECT checkpoint FROM app.job_attempts WHERE order_id = $1", [orderId])).toEqual({ checkpoint: "worker_after_claim" });
    expect(await queue.notificationState(id)).toBe("active");

    const exited = once(first, "exit");
    const killedAt = Date.now();
    expect(first.kill("SIGKILL")).toBe(true);
    const [code, signal] = (await exited) as [number | null, NodeJS.Signals | null];
    expect(first.exitCode !== null || first.signalCode !== null).toBe(true);
    // Windows has no POSIX signals: a killed process is reported by its exit code instead.
    if (process.platform !== "win32") expect(signal).toBe("SIGKILL");
    expect(await snapshot(orderId)).toMatchObject({ state: "RUNNING", generation: 1, results: 0 });

    const second = start();
    await message(second, "ready");
    await waitFor(orderIs(orderId, "COMPLETED"), "a newer generation to publish after queue recovery", 90_000);
    const recoveredMs = Date.now() - killedAt;
    expect(await snapshot(orderId)).toMatchObject({ state: "COMPLETED", payment: "SETTLED", generation: 2, results: 1, attempts: "1:ABANDONED,2:SUCCEEDED" });
    expect(await one("SELECT queue_job_id, queue_retry_count FROM app.job_attempts WHERE order_id = $1 AND generation = 2", [orderId])).toEqual({ queue_job_id: id, queue_retry_count: 1 });
    expect(await resultOf(orderId)).toMatchObject({ generation: 2, canonical_json_text: GOLDEN, sha256: GOLDEN_SHA });
    await waitFor(stateIs(queue, id, "completed"), "the job to complete", 10_000);
    expect(await count("result.published")).toBe(1);
    expect(await count("worker.attempt_abandoned")).toBe(1);
    evidence.record("t07_real_kill", {
      killedAtCheckpoint: "worker_after_claim",
      exitCode: code,
      exitSignal: signal,
      platform: process.platform,
      recoveredMs,
      attempts: "1:ABANDONED,2:SUCCEEDED",
      queueRetryCount: 1,
      results: 1,
      goldenBytes: true,
    });
  }, 150_000);
});
