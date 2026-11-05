import { randomUUID } from "node:crypto";
import { DATASET_VERSION, REPORT_VERSION, SafeError, type CheckpointName, type NewEvent } from "@fulfill402/contracts";
import { withRunTransaction, type createPool, type Delivery, type ReportQueue, type RunTransaction } from "@fulfill402/db";
import { generateReport, type GeneratedReport } from "@fulfill402/report";

type Pool = ReturnType<typeof createPool>;

/**
 * Test seams at the named worker checkpoints (docs/07). A hook that throws, or never returns,
 * stands for the process dying there: the executor does not catch it, so the "death" changes no
 * state beyond what was already committed. These are not the M4 persisted barriers.
 */
export interface ExecutorHooks {
  /** Inside the claim transaction, after its statements, before it commits; throwing rolls the claim back. */
  beforeClaimCommit?(delivery: Delivery): void;
  /**
   * After a checkpoint: worker_after_claim once the claim and the attempt's RUNNING mark have
   * committed; worker_before_result_commit with the report in memory only.
   */
  atCheckpoint?(name: CheckpointName, claim: Claim): Promise<void>;
}

export interface Claim {
  orderId: string;
  runId: string;
  generation: number;
  attemptId: string;
  delivery: Delivery;
}

export type DeliveryOutcome =
  | { kind: "published"; generation: number; sha256: string }
  | { kind: "already_completed" }
  | { kind: "not_executable"; state: string }
  | { kind: "stale"; generation: number };

export interface ExecutorOptions {
  pool: Pool;
  /** The bundled dataset bytes, exactly as read and verified against the pinned hash. */
  dataset: Uint8Array;
  hooks?: ExecutorHooks;
  /** The pure computation; replaceable so tests can force failing attempts. */
  compute?: typeof generateReport;
}

interface LockedOrder {
  state: string;
  current_generation: number;
  payment_state: string | null;
}

const EXECUTABLE = new Set(["QUEUED", "RUNNING", "RETRYING"]);

/** Locks the order (after the run row the transaction already holds) and reads its payment state. */
async function lockOrder(tx: RunTransaction, orderId: string): Promise<LockedOrder> {
  const { rows } = await tx.query<LockedOrder>(
    `SELECT o.state, o.current_generation, p.state AS payment_state
       FROM app.orders o LEFT JOIN app.payments p ON p.order_id = o.id
      WHERE o.id = $1 FOR UPDATE OF o`,
    [orderId],
  );
  if (!rows[0]) throw new SafeError("not_found", "the order does not exist");
  return rows[0];
}

function workerEvent(eventType: NewEvent["eventType"], entity: { type: "attempt" | "order" | "result"; id: string }, orderId: string, data: NewEvent["data"]): NewEvent {
  return { eventType, entityType: entity.type, entityId: entity.id, correlationId: orderId, actor: "worker", data };
}

async function runIdOf(pool: Pool, orderId: string): Promise<string> {
  const { rows } = await pool.query<{ run_id: string }>("SELECT run_id FROM app.orders WHERE id = $1", [orderId]);
  if (!rows[0]) throw new SafeError("not_found", "the order does not exist");
  return rows[0].run_id;
}

/**
 * Executes queue deliveries. Every delivery is only a hint: it claims a new generation under the
 * order lock, and only for an order whose payment is SETTLED; it computes the report outside any
 * transaction; and it publishes only while its generation is still the order's current one. One
 * stored result is promised, not one computation.
 */
export class Executor {
  readonly #pool: Pool;
  readonly #dataset: Uint8Array;
  readonly #hooks: ExecutorHooks;
  readonly #compute: typeof generateReport;

  constructor(options: ExecutorOptions) {
    this.#pool = options.pool;
    this.#dataset = options.dataset;
    this.#hooks = options.hooks ?? {};
    this.#compute = options.compute ?? generateReport;
  }

  /** Handles one delivery. A failed attempt is recorded and then thrown, which makes the queue retry. */
  async deliver(delivery: Delivery): Promise<DeliveryOutcome> {
    const claimed = await this.#claim(delivery);
    if (!("attemptId" in claimed)) return claimed;
    if (!(await this.#enterRunning(claimed))) return { kind: "stale", generation: claimed.generation };
    await this.#hooks.atCheckpoint?.("worker_after_claim", claimed);
    let report: GeneratedReport;
    try {
      report = this.#compute({ datasetVersion: DATASET_VERSION, csv: this.#dataset });
    } catch {
      return this.#fail(claimed);
    }
    await this.#hooks.atCheckpoint?.("worker_before_result_commit", claimed);
    return this.#publish(claimed, report);
  }

  async #claim(delivery: Delivery): Promise<Claim | Exclude<DeliveryOutcome, { kind: "published" | "stale" }>> {
    const { orderId } = delivery;
    const runId = await runIdOf(this.#pool, orderId);
    return withRunTransaction(this.#pool, runId, async tx => {
      const order = await lockOrder(tx, orderId);
      if (order.state === "COMPLETED") return { kind: "already_completed" as const };
      // An order without a SETTLED payment never starts work, whatever a notification says.
      if (!EXECUTABLE.has(order.state) || order.payment_state !== "SETTLED") return { kind: "not_executable" as const, state: order.state };
      const superseded = await tx.query<{ id: string; generation: number }>(
        `UPDATE app.job_attempts SET state = 'ABANDONED', finished_at = now(), error_code = 'superseded'
          WHERE order_id = $1 AND state IN ('CLAIMED', 'RUNNING') RETURNING id, generation`,
        [orderId],
      );
      const claimed = await tx.query<{ current_generation: number }>(
        "UPDATE app.orders SET state = 'RUNNING', current_generation = current_generation + 1 WHERE id = $1 RETURNING current_generation",
        [orderId],
      );
      const generation = claimed.rows[0]!.current_generation;
      const attemptId = randomUUID();
      await tx.query(
        "INSERT INTO app.job_attempts (id, order_id, generation, queue_job_id, queue_retry_count) VALUES ($1, $2, $3, $4, $5)",
        [attemptId, orderId, generation, delivery.notificationId, delivery.retryCount],
      );
      for (const old of superseded.rows) {
        await tx.appendEvent(workerEvent("worker.attempt_abandoned", { type: "attempt", id: old.id }, orderId, { generation: old.generation, supersededBy: generation }));
      }
      const data = { generation, queueRetryCount: delivery.retryCount };
      if (generation > 1) await tx.appendEvent(workerEvent("worker.retry_started", { type: "attempt", id: attemptId }, orderId, data));
      await tx.appendEvent(workerEvent("worker.attempt_claimed", { type: "attempt", id: attemptId }, orderId, data));
      this.#hooks.beforeClaimCommit?.(delivery);
      return { orderId, runId, generation, attemptId, delivery };
    });
  }

  /** CLAIMED -> RUNNING at worker_after_claim, only while the generation is still current. */
  async #enterRunning(claim: Claim): Promise<boolean> {
    return withRunTransaction(this.#pool, claim.runId, async tx => {
      const order = await lockOrder(tx, claim.orderId);
      if (order.state !== "RUNNING" || order.current_generation !== claim.generation) return false;
      const moved = await tx.query(
        "UPDATE app.job_attempts SET state = 'RUNNING', checkpoint = 'worker_after_claim' WHERE id = $1 AND state = 'CLAIMED'",
        [claim.attemptId],
      );
      if (moved.rowCount !== 1) return false;
      await tx.appendEvent(workerEvent("worker.checkpoint_reached", { type: "attempt", id: claim.attemptId }, claim.orderId, { generation: claim.generation, checkpoint: "worker_after_claim" }));
      return true;
    });
  }

  /** The fenced publication: result, completion and attempt success commit together, or not at all. */
  async #publish(claim: Claim, report: GeneratedReport): Promise<DeliveryOutcome> {
    return withRunTransaction(this.#pool, claim.runId, async tx => {
      const order = await lockOrder(tx, claim.orderId);
      if (order.state !== "RUNNING" || order.current_generation !== claim.generation) {
        // Superseded or already finished: a diagnostic only; a newer generation's state is never touched.
        await tx.query(
          `UPDATE app.job_attempts SET state = 'STALE', finished_at = now(), error_code = 'stale_generation'
            WHERE id = $1 AND state IN ('CLAIMED', 'RUNNING')`,
          [claim.attemptId],
        );
        await tx.appendEvent(workerEvent("worker.stale_completion_rejected", { type: "attempt", id: claim.attemptId }, claim.orderId, { generation: claim.generation, currentGeneration: order.current_generation }));
        return order.state === "COMPLETED" ? { kind: "already_completed" as const } : { kind: "stale" as const, generation: claim.generation };
      }
      await tx.query("UPDATE app.orders SET state = 'COMPLETED', completed_at = now() WHERE id = $1", [claim.orderId]);
      await tx.query(
        `INSERT INTO app.results (order_id, generation, report_version, canonical_json_text, sha256, byte_length)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [claim.orderId, claim.generation, REPORT_VERSION, report.text, report.sha256, report.byteLength],
      );
      const succeeded = await tx.query(
        "UPDATE app.job_attempts SET state = 'SUCCEEDED', finished_at = now(), checkpoint = 'worker_before_result_commit' WHERE id = $1 AND state = 'RUNNING'",
        [claim.attemptId],
      );
      if (succeeded.rowCount !== 1) throw new SafeError("internal", "the current attempt is not running");
      await tx.appendEvent(workerEvent("result.published", { type: "result", id: claim.orderId }, claim.orderId, { generation: claim.generation, byteLength: report.byteLength }));
      return { kind: "published" as const, generation: claim.generation, sha256: report.sha256 };
    });
  }

  /** Records a failed attempt; on the job's last delivery the order becomes FAILED. The payment stays SETTLED. */
  async #fail(claim: Claim): Promise<never> {
    const final = claim.delivery.retryCount >= claim.delivery.retryLimit;
    await withRunTransaction(this.#pool, claim.runId, async tx => {
      const order = await lockOrder(tx, claim.orderId);
      // A superseded attempt's failure changes nothing that belongs to a newer generation.
      if (order.state !== "RUNNING" || order.current_generation !== claim.generation) return;
      await tx.query(
        "UPDATE app.job_attempts SET state = 'FAILED', finished_at = now(), error_code = 'report_failed' WHERE id = $1 AND state IN ('CLAIMED', 'RUNNING')",
        [claim.attemptId],
      );
      await tx.query("UPDATE app.orders SET state = $2 WHERE id = $1", [claim.orderId, final ? "FAILED" : "RETRYING"]);
      await tx.appendEvent(workerEvent("worker.attempt_failed", { type: "attempt", id: claim.attemptId }, claim.orderId, { generation: claim.generation, final }));
      if (final) {
        await tx.appendEvent(workerEvent("order.failed", { type: "order", id: claim.orderId }, claim.orderId, { executionState: "FAILED", paymentState: "SETTLED", reason: "attempts_exhausted" }));
      }
    });
    // Failing the delivery is what makes the queue retry it, or end the job on its last attempt.
    throw new SafeError("execution_failed", final ? "the last attempt failed" : "the attempt failed and will be retried");
  }
}

/** An order whose queue job the queue reported `failed`, as one sweep pass observed it. */
export interface ExhaustedCandidate {
  orderId: string;
  runId: string;
  state: "QUEUED" | "RUNNING" | "RETRYING";
  generation: number;
  /** QUEUED: the outbox row's own job. RUNNING/RETRYING: the job that claimed the current generation. */
  notificationId: string;
}

export type ExhaustionOutcome = "failed_before_claim" | "failed_after_claim" | "fenced";

export interface SweepHooks {
  /** Test seam: after the queue reported the job failed, before the order lock is taken. */
  afterObserve?(candidate: ExhaustedCandidate): Promise<void>;
}

export interface SweepOptions {
  pool: Pool;
  queue: Pick<ReportQueue, "notificationState">;
  batch?: number;
  hooks?: SweepHooks;
}

/**
 * Fails paid orders whose queue job ended `failed` with no handler able to record it: every
 * delivery failed before a claim committed (QUEUED, generation 0), or the delivery holding the
 * current generation died on the job's last attempt. pg-boss never changes domain state itself.
 *
 * The job examined is always the one that owns the order's current state, and both identities —
 * the generation and the queue job id — are checked again under the order lock, so a stale or
 * exhausted notification can never fail a newer generation. A missing job is not evidence of
 * exhaustion and changes nothing. Passes walk the open orders with a cursor, so a long list of
 * healthy orders cannot starve later ones.
 */
export class ExhaustionSweeper {
  readonly #pool: Pool;
  readonly #queue: Pick<ReportQueue, "notificationState">;
  readonly #batch: number;
  readonly #hooks: SweepHooks;
  /**
   * Keyset cursor. The time is kept as PostgreSQL's exact microseconds since the epoch (a decimal
   * string): a JavaScript Date keeps only milliseconds, and a truncated key would select the same
   * rows again on every pass.
   */
  #after: { createdUs: string; id: string } | null = null;

  constructor(options: SweepOptions) {
    this.#pool = options.pool;
    this.#queue = options.queue;
    this.#batch = options.batch ?? 20;
    this.#hooks = options.hooks ?? {};
  }

  async pass(): Promise<{ orderId: string; outcome: ExhaustionOutcome }[]> {
    // timestamptz has microsecond resolution, so this key is exact and orders like created_at.
    const { rows } = await this.#pool.query<{ order_id: string; run_id: string; state: ExhaustedCandidate["state"]; current_generation: number; created_us: string; notification_id: string | null }>(
      `SELECT o.id AS order_id, o.run_id, o.state, o.current_generation,
              ((extract(epoch FROM o.created_at) * 1000000)::bigint)::text AS created_us,
              CASE WHEN o.state = 'QUEUED' THEN b.id::text ELSE a.queue_job_id END AS notification_id
         FROM app.orders o
         JOIN app.admission_outbox b ON b.order_id = o.id
         LEFT JOIN app.job_attempts a ON a.order_id = o.id AND a.generation = o.current_generation
        WHERE ((o.state = 'QUEUED' AND b.state = 'DELIVERED') OR o.state IN ('RUNNING', 'RETRYING'))
          AND ($2::bigint IS NULL OR ((extract(epoch FROM o.created_at) * 1000000)::bigint, o.id) > ($2::bigint, $3::uuid))
        ORDER BY o.created_at, o.id LIMIT $1`,
      [this.#batch, this.#after?.createdUs ?? null, this.#after?.id ?? null],
    );
    const last = rows.at(-1);
    this.#after = rows.length < this.#batch || !last ? null : { createdUs: last.created_us, id: last.order_id };
    const outcomes: { orderId: string; outcome: ExhaustionOutcome }[] = [];
    for (const row of rows) {
      if (!row.notification_id) continue;
      if ((await this.#queue.notificationState(row.notification_id)) !== "failed") continue;
      const candidate: ExhaustedCandidate = { orderId: row.order_id, runId: row.run_id, state: row.state, generation: row.current_generation, notificationId: row.notification_id };
      await this.#hooks.afterObserve?.(candidate);
      outcomes.push({ orderId: row.order_id, outcome: await this.#failExhausted(candidate) });
    }
    return outcomes;
  }

  async #failExhausted(candidate: ExhaustedCandidate): Promise<ExhaustionOutcome> {
    const { orderId } = candidate;
    return withRunTransaction(this.#pool, candidate.runId, async tx => {
      const { rows } = await tx.query<{ state: string; current_generation: number; outbox_id: string; outbox_state: string; attempt_id: string | null; queue_job_id: string | null }>(
        `SELECT o.state, o.current_generation, b.id::text AS outbox_id, b.state AS outbox_state, a.id AS attempt_id, a.queue_job_id
           FROM app.orders o
           JOIN app.admission_outbox b ON b.order_id = o.id
           LEFT JOIN app.job_attempts a ON a.order_id = o.id AND a.generation = o.current_generation
          WHERE o.id = $1 FOR UPDATE OF o`,
        [orderId],
      );
      const now = rows[0];
      if (!now || now.current_generation !== candidate.generation) return "fenced";
      if (candidate.state === "QUEUED") {
        // No delivery ever committed a claim: the outbox row's own job was the order's only one.
        if (now.state !== "QUEUED" || now.outbox_state !== "DELIVERED" || now.outbox_id !== candidate.notificationId) return "fenced";
        await tx.query("UPDATE app.orders SET state = 'FAILED' WHERE id = $1", [orderId]);
        await tx.appendEvent(workerEvent("order.failed", { type: "order", id: orderId }, orderId, { executionState: "FAILED", paymentState: "SETTLED", reason: "queue_exhausted_before_claim" }));
        return "failed_before_claim";
      }
      if ((now.state !== "RUNNING" && now.state !== "RETRYING") || now.queue_job_id !== candidate.notificationId || !now.attempt_id) return "fenced";
      const abandoned = await tx.query(
        "UPDATE app.job_attempts SET state = 'ABANDONED', finished_at = now(), error_code = 'queue_exhausted' WHERE id = $1 AND state IN ('CLAIMED', 'RUNNING')",
        [now.attempt_id],
      );
      if (abandoned.rowCount === 1) {
        await tx.appendEvent(workerEvent("worker.attempt_abandoned", { type: "attempt", id: now.attempt_id }, orderId, { generation: candidate.generation, reason: "queue_exhausted" }));
      }
      await tx.query("UPDATE app.orders SET state = 'FAILED' WHERE id = $1", [orderId]);
      await tx.appendEvent(workerEvent("order.failed", { type: "order", id: orderId }, orderId, { executionState: "FAILED", paymentState: "SETTLED", reason: "queue_exhausted" }));
      return "failed_after_claim";
    });
  }
}
