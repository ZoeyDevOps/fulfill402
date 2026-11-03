import type pg from "pg";
import { newEventSchema, SafeError, type NewEvent, type PaymentMode } from "@fulfill402/contracts";

export interface TransactionLimits {
  /** Longest wait for a row lock. */
  lockTimeoutMs: number;
  /** Longest single statement. */
  statementTimeoutMs: number;
  /** Longest pause between statements; a transaction awaiting anything else is terminated. */
  idleTimeoutMs: number;
}

export const DEFAULT_TRANSACTION_LIMITS: TransactionLimits = { lockTimeoutMs: 5000, statementTimeoutMs: 5000, idleTimeoutMs: 5000 };

export interface AppendedEvent {
  seq: number;
  occurredAt: Date;
}

export interface RunTransaction {
  readonly runId: string;
  readonly paymentMode: PaymentMode;
  query<R extends pg.QueryResultRow = pg.QueryResultRow>(text: string, values?: unknown[]): Promise<pg.QueryResult<R>>;
  /** Appends a safe event; the database allocates its sequence from the locked run row. */
  appendEvent(event: NewEvent): Promise<AppendedEvent>;
}

export async function insertEvent(client: pg.ClientBase, runId: string, event: NewEvent): Promise<AppendedEvent> {
  const parsed = newEventSchema.safeParse(event);
  if (!parsed.success) throw new SafeError("unsafe_event", "event rejected by the event contract");
  const value = parsed.data;
  const { rows } = await client.query<{ seq: string; occurred_at: Date }>(
    `INSERT INTO app.events (run_id, event_type, entity_type, entity_id, correlation_id, actor, safe_payload)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING seq, occurred_at`,
    [runId, value.eventType, value.entityType, value.entityId, value.correlationId, value.actor, JSON.stringify(value.data)],
  );
  return { seq: Number(rows[0]!.seq), occurredAt: rows[0]!.occurred_at };
}

async function setLimits(client: pg.ClientBase, limits: TransactionLimits): Promise<void> {
  // SET LOCAL takes no parameters; the values are integers from code.
  await client.query(
    `SET LOCAL lock_timeout = ${Math.trunc(limits.lockTimeoutMs)};
     SET LOCAL statement_timeout = ${Math.trunc(limits.statementTimeoutMs)};
     SET LOCAL idle_in_transaction_session_timeout = ${Math.trunc(limits.idleTimeoutMs)}`,
  );
}

/**
 * Runs `work` in one short transaction for a run. The run row is locked first, so the run's
 * domain transactions serialize and their events commit in sequence order; lock other rows after
 * it in the documented order (run, order, payment/attempt/outbox/result, events). `work` must only
 * issue SQL: no network, queue, file, delay or computation belongs inside, and the idle timeout
 * terminates a transaction that waits on anything else.
 */
export async function withRunTransaction<T>(
  pool: pg.Pool,
  runId: string,
  work: (tx: RunTransaction) => Promise<T>,
  limits: TransactionLimits = DEFAULT_TRANSACTION_LIMITS,
): Promise<T> {
  const client = await pool.connect();
  let discard = false;
  // A connection the server terminates mid-transaction emits "error" on the checked-out client;
  // handle it here (the pending query also rejects) and discard the connection.
  const onError = () => {
    discard = true;
  };
  client.on("error", onError);
  try {
    try {
      await client.query("BEGIN");
    } catch (error) {
      discard = true;
      throw error;
    }
    try {
      await setLimits(client, limits);
      const { rows } = await client.query<{ payment_mode: PaymentMode }>(
        "SELECT payment_mode FROM app.demo_runs WHERE id = $1 FOR NO KEY UPDATE",
        [runId],
      );
      if (!rows[0]) throw new SafeError("run_not_found", "the run does not exist");
      const tx: RunTransaction = {
        runId,
        paymentMode: rows[0].payment_mode,
        query: (text, values) => client.query(text, values),
        appendEvent: event => insertEvent(client, runId, event),
      };
      const result = await work(tx);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      // A connection the server terminated (for example by the idle timeout) cannot roll back.
      await client.query("ROLLBACK").catch(() => {
        discard = true;
      });
      throw error;
    }
  } finally {
    client.off("error", onError);
    client.release(discard ? true : undefined);
  }
}
