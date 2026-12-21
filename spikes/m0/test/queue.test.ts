// M0 / F402-002: pg-boss crash, expiry, retry, attempt identity, and fenced
// completion against a real Postgres 17 server, with real worker child processes.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type pg from "pg";
import { PgBoss } from "pg-boss";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createPool, requireDatabaseUrl, serverVersion } from "../src/db.ts";
import { createEvidenceLog } from "../src/evidence.ts";
import { BOSS_SCHEMA, DEFAULT_SUPERVISION, EXPIRY_ONLY, TUNED, type QueueProfile } from "../src/queue-config.ts";
import { QUEUE_SCHEMA_SQL, REPORT_SHA256 } from "../src/queue-domain.ts";
import { spawnWorker, stopWorker, type WorkerHandle, type WorkerMessage } from "../src/queue-harness.ts";

const RECOVERY_TARGET_MS = 45_000;

/** The installed pg-boss, so the evidence names what ran, not a remembered pin. */
function pgBossVersion(): string {
  const manifest = new URL("../node_modules/pg-boss/package.json", import.meta.url);
  return (JSON.parse(readFileSync(manifest, "utf8")) as { version: string }).version;
}
const evidence = createEvidenceLog("queue");
let pool: pg.Pool;
let postgresVersion = "";
const workers: WorkerHandle[] = [];
const bosses: PgBoss[] = [];

beforeAll(async () => {
  pool = createPool();
  postgresVersion = await serverVersion(pool);
  expect(postgresVersion).toMatch(/^17\./);
  await pool.query(QUEUE_SCHEMA_SQL);
  await pool.query(`DROP SCHEMA IF EXISTS ${BOSS_SCHEMA} CASCADE`);
  // Migrate once so worker children can start with migrate: false.
  const installer = new PgBoss({
    connectionString: requireDatabaseUrl(),
    schema: BOSS_SCHEMA,
    supervise: false,
    schedule: false,
  });
  await installer.start();
  await installer.stop({ graceful: false, close: true });
});

afterEach(async () => {
  if (process.env.M0_DEBUG) {
    for (const worker of workers) console.log(worker.child.pid, JSON.stringify(worker.messages));
  }
  for (const worker of workers.splice(0)) {
    if (worker.child.signalCode === null && worker.child.exitCode === null) worker.child.kill("SIGCONT");
    await stopWorker(worker);
  }
  for (const boss of bosses.splice(0)) await boss.stop({ graceful: false, close: true });
});

afterAll(async () => {
  await pool?.end();
  const fixtureSha = readFileSync(new URL("../../../fixtures/expected-report.sha256", import.meta.url), "utf8")
    .trim()
    .split(/\s+/)[0];
  evidence.flush({
    postgresServerVersion: postgresVersion,
    pgBoss: pgBossVersion(),
    recoveryTargetMs: RECOVERY_TARGET_MS,
    resultSha256MatchesFixture: fixtureSha === REPORT_SHA256,
  });
});

/** The API-side pg-boss instance: it sends jobs and runs supervision (expiry/heartbeat sweeps). */
async function startSupervisor(profile: QueueProfile): Promise<{ boss: PgBoss; queue: string }> {
  const boss = new PgBoss({
    connectionString: requireDatabaseUrl(),
    schema: BOSS_SCHEMA,
    supervise: true,
    migrate: false,
    schedule: false,
    superviseIntervalSeconds: profile.superviseIntervalSeconds,
    monitorIntervalSeconds: profile.monitorIntervalSeconds,
  });
  boss.on("error", () => undefined);
  await boss.start();
  bosses.push(boss);
  const queue = `m0-report-${randomUUID().slice(0, 8)}`;
  await boss.createQueue(queue, profile.queue);
  return { boss, queue };
}

function startWorker(queue: string, profile: QueueProfile): WorkerHandle {
  const worker = spawnWorker(queue, profile.pollingIntervalSeconds);
  workers.push(worker);
  return worker;
}

async function createOrder(): Promise<string> {
  const id = randomUUID();
  await pool.query("INSERT INTO m0_queue.orders (id, state) VALUES ($1, 'QUEUED')", [id]);
  return id;
}

async function attempts(orderId: string) {
  const { rows } = await pool.query(
    `SELECT generation, queue_retry_count, state FROM m0_queue.job_attempts WHERE order_id = $1 ORDER BY generation`,
    [orderId],
  );
  return rows as { generation: number; queue_retry_count: number; state: string }[];
}

async function results(orderId: string) {
  const { rows } = await pool.query("SELECT generation, sha256 FROM m0_queue.results WHERE order_id = $1", [orderId]);
  return rows as { generation: number; sha256: string }[];
}

async function waitForJobState(boss: PgBoss, queue: string, id: string, state: string, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const job = await boss.getJobById(queue, id);
    if (job?.state === state) return job;
    if (Date.now() > deadline) throw new Error(`job ${id} did not reach ${state}; last ${job?.state}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** Counts from a pg-boss command response (declared as an empty interface); job ids stay out of evidence. */
function commandCounts(response: unknown): { requested: number; affected: number } {
  const { requested, affected } = response as { requested: number; affected: number };
  return { requested, affected };
}

function settings(profile: QueueProfile) {
  return {
    retryLimit: profile.queue.retryLimit ?? null,
    retryDelay: profile.queue.retryDelay ?? null,
    expireInSeconds: profile.queue.expireInSeconds ?? null,
    heartbeatSeconds: profile.queue.heartbeatSeconds ?? null,
    heartbeatRefreshSeconds: profile.queue.heartbeatSeconds ? profile.queue.heartbeatSeconds / 2 : null,
    superviseIntervalSeconds: profile.superviseIntervalSeconds,
    monitorIntervalSeconds: profile.monitorIntervalSeconds,
    pollingIntervalSeconds: profile.pollingIntervalSeconds,
  };
}

/** F3 + F4 shape: SIGKILL the worker child after claim, start a new child, measure redelivery. */
async function killAndRecover(profile: QueueProfile, trial: number) {
  const { boss, queue } = await startSupervisor(profile);
  const orderId = await createOrder();
  const first = startWorker(queue, profile);
  await first.waitFor((m) => m.type === "ready", 15_000);
  const jobId = (await boss.send(queue, { orderId }))!;

  const claimed = await first.waitFor((m) => m.type === "claimed", 15_000);
  expect(claimed).toMatchObject({ jobId, retryCount: 0, generation: 1 });
  const activeBefore = await boss.getJobById(queue, jobId);

  const killedAt = Date.now();
  first.child.kill("SIGKILL");
  const exit = await first.exited;
  expect(exit.signal).toBe("SIGKILL");

  const second = startWorker(queue, profile);
  const reclaimed = await second.waitFor((m) => m.type === "claimed", 150_000);
  const recoveryMs = reclaimed.at - killedAt;
  expect(reclaimed).toMatchObject({ jobId, retryCount: 1, generation: 2 });
  expect(reclaimed.pid).not.toBe(claimed.pid);
  expect(await results(orderId)).toEqual([]);

  second.command("continue");
  const published = await second.waitFor((m) => m.type === "published", 15_000);
  expect(published.outcome).toBe("published");
  const completed = await waitForJobState(boss, queue, jobId, "completed", 15_000);

  expect(await results(orderId)).toEqual([{ generation: 2, sha256: REPORT_SHA256 }]);
  expect(await attempts(orderId)).toEqual([
    { generation: 1, queue_retry_count: 0, state: "ABANDONED" },
    { generation: 2, queue_retry_count: 1, state: "SUCCEEDED" },
  ]);

  const observation = {
    profile: profile.label,
    trial,
    settings: settings(profile),
    killedChildExit: { code: exit.code, signal: exit.signal },
    jobStateWhileFirstChildHeldIt: activeBefore?.state ?? null,
    sameQueueJobIdAcrossAttempts: reclaimed.jobId === claimed.jobId,
    retryCounts: [claimed.retryCount ?? null, reclaimed.retryCount ?? null],
    generations: [claimed.generation ?? null, reclaimed.generation ?? null],
    killToReclaimMs: recoveryMs,
    meetsRecoveryTarget: recoveryMs <= RECOVERY_TARGET_MS,
    finalJobState: completed.state,
    resultsPublished: (await results(orderId)).length,
  };
  evidence.record(`kill_and_recover:${profile.label}:${trial}`, observation);
  return observation;
}

describe("pg-boss crash and retry against Postgres 17", () => {
  it("tuned heartbeat profile: SIGKILLed attempt is redelivered within the recovery target (3 trials)", async () => {
    const trials = [];
    for (let trial = 1; trial <= 3; trial += 1) {
      trials.push(await killAndRecover(TUNED, trial));
    }
    for (const trial of trials) expect(trial.killToReclaimMs).toBeLessThanOrEqual(RECOVERY_TARGET_MS);
  }, 240_000);

  it("expiry without heartbeat: redelivery waits for expireInSeconds", async () => {
    const observation = await killAndRecover(EXPIRY_ONLY, 1);
    expect(observation.killToReclaimMs).toBeGreaterThanOrEqual((EXPIRY_ONLY.queue.expireInSeconds! - 1) * 1000);
  }, 180_000);

  it("default 60 s supervise/monitor intervals: measured, not assumed", async () => {
    await killAndRecover(DEFAULT_SUPERVISION, 1);
  }, 240_000);

  it("a stalled (SIGSTOP) worker loses its claim; its late publication and completion are fenced", async () => {
    const { boss, queue } = await startSupervisor(TUNED);
    const orderId = await createOrder();
    const stale = startWorker(queue, TUNED);
    await stale.waitFor((m) => m.type === "ready", 15_000);
    const jobId = (await boss.send(queue, { orderId }))!;
    const staleClaim = await stale.waitFor((m) => m.type === "claimed", 15_000);

    stale.child.kill("SIGSTOP");
    const stoppedAt = Date.now();
    const current = startWorker(queue, TUNED);
    const currentClaim = await current.waitFor((m) => m.type === "claimed", 60_000);
    expect(currentClaim).toMatchObject({ jobId, retryCount: 1, generation: 2 });

    stale.child.kill("SIGCONT");
    stale.command("continue");
    const stalePublication = await stale.waitFor((m) => m.type === "published", 15_000);
    expect(stalePublication.outcome).toBe("stale_generation");
    // Give the stale child's pg-boss time to attempt its own fenced completion.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    const afterStale = await boss.getJobById(queue, jobId);
    expect(afterStale).toMatchObject({ state: "active", retryCount: 1 });
    expect(await results(orderId)).toEqual([]);

    current.command("continue");
    const currentPublication = await current.waitFor((m) => m.type === "published", 15_000);
    expect(currentPublication.outcome).toBe("published");
    await waitForJobState(boss, queue, jobId, "completed", 15_000);

    // A late duplicate delivery for the completed order publishes nothing new.
    // Both children poll the queue, so either may receive it.
    const duplicateId = (await boss.send(queue, { orderId }))!;
    const skipped = await Promise.any(
      [stale, current].map((worker) => worker.waitFor((m) => m.type === "skipped_completed", 15_000)),
    );
    await waitForJobState(boss, queue, duplicateId, "completed", 15_000);

    const { rows: diagnostics } = await pool.query(
      "SELECT generation, event FROM m0_queue.diagnostics WHERE order_id = $1 ORDER BY id",
      [orderId],
    );
    expect(await results(orderId)).toEqual([{ generation: 2, sha256: REPORT_SHA256 }]);
    expect(diagnostics).toEqual([{ generation: 1, event: "stale_completion_rejected" }]);
    evidence.record("stalled_worker_fencing", {
      settings: settings(TUNED),
      staleClaim: { retryCount: staleClaim.retryCount ?? null, generation: staleClaim.generation ?? null },
      currentClaim: { retryCount: currentClaim.retryCount ?? null, generation: currentClaim.generation ?? null },
      stopToReclaimMs: currentClaim.at - stoppedAt,
      stalePublicationOutcome: stalePublication.outcome ?? null,
      jobAfterStaleCompletionAttempt: { state: afterStale!.state, retryCount: afterStale!.retryCount },
      currentPublicationOutcome: currentPublication.outcome ?? null,
      lateDuplicateDelivery: skipped.type,
      results: (await results(orderId)).map((r) => ({ generation: r.generation })),
      attempts: await attempts(orderId),
      diagnostics: diagnostics.map((d) => `${d.event}@${d.generation}`),
    });
  }, 180_000);

  it("complete({ id, retryCount }) is fenced to the attempt; complete(id) is not", async () => {
    const { boss, queue } = await startSupervisor({ ...TUNED, queue: { ...TUNED.queue, retryDelay: 0 } });
    const jobId = (await boss.send(queue, { probe: true }))!;
    const [attempt0] = await boss.fetch(queue);
    const failResponse = await boss.fail(queue, { id: attempt0!.id, retryCount: attempt0!.retryCount });
    const [attempt1] = await boss.fetch(queue);
    const fencedStale = await boss.complete(queue, { id: jobId, retryCount: 0 });
    const stillActive = await boss.getJobById(queue, jobId);
    const unfenced = await boss.complete(queue, jobId);
    const afterUnfenced = await boss.getJobById(queue, jobId);

    expect(attempt0?.retryCount).toBe(0);
    expect(attempt1?.retryCount).toBe(1);
    expect(stillActive?.state).toBe("active");
    expect(afterUnfenced?.state).toBe("completed");
    evidence.record("explicit_completion_fencing", {
      attemptRetryCounts: [attempt0!.retryCount, attempt1!.retryCount],
      failResponse: commandCounts(failResponse),
      staleAttemptCompleteResponse: commandCounts(fencedStale),
      stateAfterStaleAttemptComplete: stillActive!.state,
      bareIdCompleteResponse: commandCounts(unfenced),
      stateAfterBareIdComplete: afterUnfenced!.state,
    });
  });

  it("retry limit: three failing attempts end in pg-boss state failed", async () => {
    const profile = TUNED;
    const { boss, queue } = await startSupervisor(profile);
    const orderId = await createOrder();
    const worker = startWorker(queue, profile);
    await worker.waitFor((m) => m.type === "ready", 15_000);
    const jobId = (await boss.send(queue, { orderId }))!;

    const claims: WorkerMessage[] = [];
    for (let attempt = 0; attempt <= profile.queue.retryLimit!; attempt += 1) {
      const claim = await worker.waitFor((m) => m.type === "claimed" && m.retryCount === attempt, 30_000);
      claims.push(claim);
      worker.command("fail");
    }
    const failed = await waitForJobState(boss, queue, jobId, "failed", 15_000);
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    const extraClaims = worker.messages.filter((m) => m.type === "claimed").length - claims.length;

    expect(claims.map((c) => c.generation)).toEqual([1, 2, 3]);
    expect(failed.retryCount).toBe(2);
    expect(extraClaims).toBe(0);
    expect(await results(orderId)).toEqual([]);
    evidence.record("retry_limit_exhaustion", {
      settings: settings(profile),
      attempts: claims.length,
      retryCounts: claims.map((c) => c.retryCount ?? null),
      generations: claims.map((c) => c.generation ?? null),
      gapsBetweenAttemptsMs: claims.slice(1).map((c, i) => c.at - claims[i]!.at),
      finalJobState: failed.state,
      finalRetryCount: failed.retryCount,
      furtherDeliveriesAfterFailed: extraClaims,
      domainOrderStateAfterExhaustion: (await pool.query("SELECT state FROM m0_queue.orders WHERE id = $1", [orderId]))
        .rows[0].state,
    });
  }, 120_000);
});
