import type pg from "pg";
import { SafeError, TRACE_SCHEMA_VERSION, type EventEnvelope } from "@fulfill402/contracts";

export interface EventPage {
  events: EventEnvelope[];
  /** Resume cursor: pass as afterSeq to read the next page. Equals afterSeq when nothing new. */
  cursor: number;
}

interface EventRow {
  run_id: string;
  seq: string;
  occurred_at: Date;
  actor: EventEnvelope["actor"];
  event_type: EventEnvelope["eventType"];
  entity_type: EventEnvelope["entityType"];
  entity_id: string;
  correlation_id: string | null;
  mode: EventEnvelope["paymentMode"];
  safe_payload: EventEnvelope["data"];
}

export const MAX_EVENT_PAGE = 500;

/**
 * Committed events of one run with seq greater than `afterSeq`, in order. Because a run's events
 * commit in sequence order, every page continues exactly where the cursor stopped: a reader that
 * reconnects with its last applied seq misses nothing and receives nothing twice.
 */
export async function readEvents(
  db: pg.Pool | pg.ClientBase,
  runId: string,
  afterSeq: number,
  limit = 100,
): Promise<EventPage> {
  if (!Number.isSafeInteger(afterSeq) || afterSeq < 0) throw new SafeError("invalid_request", "afterSeq must be a non-negative integer");
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_EVENT_PAGE) {
    throw new SafeError("invalid_request", `limit must be between 1 and ${MAX_EVENT_PAGE}`);
  }
  const { rows } = await db.query<EventRow>(
    `SELECT run_id, seq, occurred_at, actor, event_type, entity_type, entity_id, correlation_id, mode, safe_payload
       FROM app.events WHERE run_id = $1 AND seq > $2 ORDER BY seq LIMIT $3`,
    [runId, afterSeq, limit],
  );
  const events = rows.map(
    (row): EventEnvelope => ({
      schemaVersion: TRACE_SCHEMA_VERSION,
      runId: row.run_id,
      seq: Number(row.seq),
      timestamp: row.occurred_at.toISOString(),
      actor: row.actor,
      eventType: row.event_type,
      entityType: row.entity_type,
      entityId: row.entity_id,
      correlationId: row.correlation_id,
      paymentMode: row.mode,
      data: row.safe_payload,
    }),
  );
  return { events, cursor: events.at(-1)?.seq ?? afterSeq };
}
