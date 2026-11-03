import { randomUUID } from "node:crypto";
import type pg from "pg";
import { SafeError, type PaymentMode } from "@fulfill402/contracts";
import { sqlState } from "./connection.ts";
import { DEFAULT_TRANSACTION_LIMITS, insertEvent, withRunTransaction } from "./transaction.ts";

export interface StartedRun {
  runId: string;
  seq: number;
}

/**
 * Creates the single active run and its run.started event in one transaction. A second active run
 * is refused by the partial unique index, reported as active_run_exists.
 */
export async function createRun(pool: pg.Pool, input: { paymentMode: PaymentMode; fixtureHash: string }): Promise<StartedRun> {
  const runId = randomUUID();
  const client = await pool.connect();
  let discard = false;
  // A connection the server terminates mid-transaction emits "error" on the checked-out client;
  // handle it here (the pending query also rejects) and discard the connection.
  const onError = () => {
    discard = true;
  };
  client.on("error", onError);
  try {
    await client.query("BEGIN");
    try {
      await client.query(
        `SET LOCAL lock_timeout = ${DEFAULT_TRANSACTION_LIMITS.lockTimeoutMs}; SET LOCAL idle_in_transaction_session_timeout = ${DEFAULT_TRANSACTION_LIMITS.idleTimeoutMs}`,
      );
      await client.query("INSERT INTO app.demo_runs (id, payment_mode, fixture_hash) VALUES ($1, $2, $3)", [
        runId,
        input.paymentMode,
        input.fixtureHash,
      ]);
      const { seq } = await insertEvent(client, runId, {
        eventType: "run.started",
        entityType: "run",
        entityId: runId,
        actor: "operator",
        data: { paymentMode: input.paymentMode },
      });
      await client.query("COMMIT");
      return { runId, seq };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {
        discard = true;
      });
      if (sqlState(error) === "23505" && (error as { constraint?: string }).constraint === "demo_runs_one_active") {
        throw new SafeError("active_run_exists", "another run is already active");
      }
      throw error;
    }
  } finally {
    client.off("error", onError);
    client.release(discard ? true : undefined);
  }
}

/** Ends the active run and appends run.completed in the same transaction. */
export async function completeRun(pool: pg.Pool, runId: string, outcome: "COMPLETED" | "ABANDONED" = "COMPLETED"): Promise<number> {
  return withRunTransaction(pool, runId, async tx => {
    const { rowCount } = await tx.query("UPDATE app.demo_runs SET state = $2, ended_at = now() WHERE id = $1 AND state = 'ACTIVE'", [
      runId,
      outcome,
    ]);
    if (rowCount !== 1) throw new SafeError("run_not_found", "the run is not active");
    const { seq } = await tx.appendEvent({
      eventType: "run.completed",
      entityType: "run",
      entityId: runId,
      actor: "operator",
      data: { outcome },
    });
    return seq;
  });
}
