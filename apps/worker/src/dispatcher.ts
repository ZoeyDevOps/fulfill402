import { withRunTransaction, type createPool, type ReportQueue } from "@fulfill402/db";

type Pool = ReturnType<typeof createPool>;

/** Test seams: a hook that throws stands for the process dying there; the dispatcher does not catch it. */
export interface DispatcherHooks {
  /** After the claim committed, before the queue is called. */
  beforePublish?(row: PendingNotification): Promise<void>;
  /** After the queue accepted (or already held) the job, before the outbox row is acknowledged. */
  afterPublishBeforeAcknowledge?(row: PendingNotification): Promise<void>;
}

export interface DispatcherOptions {
  pool: Pool;
  queue: Pick<ReportQueue, "publish">;
  hooks?: DispatcherHooks;
  /** How long a claimed row stays invisible; a crashed dispatcher's row becomes due again after it. */
  leaseMs?: number;
  /** Delay before a row whose publication failed is tried again. */
  retryDelayMs?(attempts: number): number;
  batch?: number;
}

export interface PendingNotification {
  outboxId: string;
  orderId: string;
  runId: string;
  attempts: number;
}

const DEFAULT_LEASE_MS = 30_000;
const defaultRetryDelay = (attempts: number): number => Math.min(60_000, 1000 * 2 ** Math.min(attempts, 6));

/**
 * Drains due admission outbox rows to the queue: claim, publish, acknowledge. The claim and the
 * acknowledgement are short transactions; the queue call happens between them with no transaction
 * open. Delivery is at least once: a crash after publication republishes the row under the same
 * job id (the outbox row id), and the order's generation absorbs any duplicate that reaches a worker.
 */
export async function dispatchOutbox(options: DispatcherOptions): Promise<{ delivered: number; failed: number }> {
  const { pool, queue } = options;
  const hooks = options.hooks ?? {};
  const claimed = await pool.query<{ id: string; order_id: string; run_id: string; dispatch_attempts: number }>(
    `WITH due AS (
       SELECT id FROM app.admission_outbox
        WHERE state = 'PENDING' AND next_attempt_at <= clock_timestamp()
        ORDER BY next_attempt_at, id LIMIT $1 FOR UPDATE SKIP LOCKED)
     UPDATE app.admission_outbox b
        SET dispatch_attempts = b.dispatch_attempts + 1,
            next_attempt_at = clock_timestamp() + ($2 * interval '1 millisecond')
       FROM due WHERE b.id = due.id
     RETURNING b.id, b.order_id, b.dispatch_attempts, (SELECT run_id FROM app.orders WHERE id = b.order_id) AS run_id`,
    [options.batch ?? 10, options.leaseMs ?? DEFAULT_LEASE_MS],
  );
  let delivered = 0;
  let failed = 0;
  for (const row of claimed.rows) {
    const item: PendingNotification = { outboxId: row.id, orderId: row.order_id, runId: row.run_id, attempts: row.dispatch_attempts };
    await hooks.beforePublish?.(item);
    try {
      // False means the job already exists (an earlier publication whose acknowledgement was lost).
      await queue.publish(item.outboxId, item.orderId);
    } catch {
      failed += 1;
      await pool.query(
        `UPDATE app.admission_outbox SET last_error_code = 'queue_publish_failed',
                next_attempt_at = clock_timestamp() + ($2 * interval '1 millisecond')
          WHERE id = $1 AND state = 'PENDING'`,
        [item.outboxId, (options.retryDelayMs ?? defaultRetryDelay)(item.attempts)],
      );
      continue;
    }
    await hooks.afterPublishBeforeAcknowledge?.(item);
    await withRunTransaction(pool, item.runId, async tx => {
      const marked = await tx.query(
        "UPDATE app.admission_outbox SET state = 'DELIVERED', delivered_at = now(), last_error_code = NULL WHERE id = $1 AND state = 'PENDING'",
        [item.outboxId],
      );
      if (marked.rowCount === 1) {
        await tx.appendEvent({
          eventType: "queue.notification_published",
          entityType: "queue",
          entityId: item.outboxId,
          correlationId: item.orderId,
          actor: "dispatcher",
          data: { dispatchAttempts: item.attempts },
        });
      }
    });
    delivered += 1;
  }
  return { delivered, failed };
}
