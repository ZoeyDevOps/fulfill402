import type { EventEnvelope } from "./events.ts";
import { assertSafePayload, type SafeObject } from "./safe-payload.ts";

/**
 * M5 operator dashboard contracts (ADR-056 to ADR-060). The snapshot is read from committed state in
 * one REPEATABLE READ transaction; `cursor` is the highest event seq visible in that same snapshot.
 * Every count is derived there. A value the API cannot derive is `null` and renders as unknown.
 */
export type ProcessObservation =
  | { kind: "none" }
  | { kind: "parked"; checkpoint: string; generation: number; at: string }
  | { kind: "kill_claimed"; checkpoint: string; generation: number; childSequence: number | null; at: string }
  | { kind: "exited"; checkpoint: string; generation: number; childSequence: number | null; exitCode: number | null; exitSignal: string | null; observedAt: string }
  | { kind: "restarted"; childSequence: number | null; at: string }
  | { kind: "released"; checkpoint: string; generation: number; releasedBy: string; at: string };

export interface DashboardSnapshot {
  run: { runId: string; paymentMode: "simulated" | "base-sepolia"; state: "ACTIVE" | "COMPLETED" | "ABANDONED"; startedAt: string } | null;
  cursor: number;
  order: {
    orderId: string;
    keySuffix: string;
    inputHash: string;
    state: string;
    currentGeneration: number;
    /**
     * F1 as observed: "held" while the API holds the admitted response at its barrier, "released"
     * once released but before the API recorded the drop, "dropped" after the API recorded it.
     */
    responseHold: "none" | "held" | "released" | "dropped";
  } | null;
  payment: {
    state: "PREPARED" | "SUBMITTING" | "SETTLED" | "UNRESOLVED" | "REJECTED";
    mode: "simulated" | "base-sepolia";
    simulatedReceiptSuffix: string | null;
    confirmedAt: string | null;
    errorCode: string | null;
  } | null;
  quote: { amountAtomic: string; network: string; asset: string } | null;
  worker: {
    latestAttempt: { generation: number; state: string; checkpoint: string | null; startedAt: string; finishedAt: string | null } | null;
    process: ProcessObservation;
  };
  result: { orderId: string; generation: number; sha256: string; byteLength: number; publishedAt: string } | null;
  counters: {
    logicalOrders: number;
    /** The buyer's journal is not reported to the API, so authorizations it created are not derivable. */
    authorizationsCreated: null;
    authorizationsBound: number;
    creditedSettlements: number;
    attempts: number;
    publishedResults: number;
  } | null;
  lab: {
    pending: { command: string; checkpoint: string | null }[];
    dropUsed: boolean;
    parkedWorkerBarrier: { name: string; generation: number } | null;
  } | null;
}

/**
 * Keys of an event's `data` the dashboard may show. The inspector receives nothing else: an unlisted
 * key is dropped and only the number of dropped keys is reported. Values must be scalars and pass the
 * payload tripwire again on the way out.
 */
export const DISPLAYABLE_EVENT_KEYS = [
  "byteLength", "checkpoint", "childPid", "childSequence", "control", "copies", "currentGeneration",
  "dispatchAttempts", "executionState", "exitCode", "exitSignal", "final", "generation", "observedAt",
  "outcome", "owner", "paymentMode", "paymentState", "queueRetryCount", "reason", "releasedBy", "resumed",
  "simulated", "supersededBy",
] as const;
const DISPLAYABLE = new Set<string>(DISPLAYABLE_EVENT_KEYS);

export interface DisplayEvent {
  seq: number;
  runId: string;
  eventType: EventEnvelope["eventType"];
  actor: EventEnvelope["actor"];
  entityType: EventEnvelope["entityType"];
  entityId: string;
  correlationId: string | null;
  timestamp: string;
  paymentMode: EventEnvelope["paymentMode"];
  data: Record<string, string | number | boolean | null>;
  omittedFields: number;
}

/** The server-side projection every streamed event passes through. */
export function toDisplayEvent(event: EventEnvelope): DisplayEvent {
  const data: Record<string, string | number | boolean | null> = {};
  let omitted = 0;
  for (const [key, value] of Object.entries(event.data)) {
    if (DISPLAYABLE.has(key) && (value === null || ["string", "number", "boolean"].includes(typeof value))) data[key] = value as string | number | boolean | null;
    else omitted += 1;
  }
  let safe: SafeObject = data;
  try {
    assertSafePayload(safe);
  } catch {
    // A value that no longer passes the tripwire is withheld entirely rather than partially shown.
    omitted += Object.keys(data).length;
    safe = {};
  }
  return {
    seq: event.seq, runId: event.runId, eventType: event.eventType, actor: event.actor, entityType: event.entityType,
    entityId: event.entityId, correlationId: event.correlationId, timestamp: event.timestamp, paymentMode: event.paymentMode,
    data: safe as DisplayEvent["data"], omittedFields: omitted,
  };
}
