import type pg from "pg";
import { buildTrace, type EventEnvelope, type TraceFile } from "@fulfill402/contracts";
import { MAX_EVENT_PAGE, readEvents } from "./events.ts";

/**
 * The public trace of one run (M6, ADR-066): its committed events in seq order, projected through the
 * shared allowlist. Run row and events are read in one REPEATABLE READ snapshot, so the export is a
 * consistent prefix of the run's commit order even while the run is still active. Null when the run
 * does not exist.
 */
export async function readTrace(pool: pg.Pool, runId: string): Promise<TraceFile | null> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const { rows } = await client.query<{ payment_mode: TraceFile["paymentMode"]; state: TraceFile["runState"] }>(
      "SELECT payment_mode, state FROM app.demo_runs WHERE id = $1", [runId]);
    const run = rows[0];
    if (!run) { await client.query("COMMIT"); return null; }
    const events: EventEnvelope[] = [];
    for (let cursor = 0; ;) {
      const page = await readEvents(client, runId, cursor, MAX_EVENT_PAGE);
      events.push(...page.events);
      if (page.events.length < MAX_EVENT_PAGE) break;
      cursor = page.cursor;
    }
    await client.query("COMMIT");
    return buildTrace({ runId, paymentMode: run.payment_mode, state: run.state }, events);
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
