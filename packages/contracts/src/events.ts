import { z } from "zod";
import { PAYMENT_MODES } from "./constants.ts";
import { assertSafePayload, type SafeObject } from "./safe-payload.ts";

export const TRACE_SCHEMA_VERSION = "fulfill402.trace.v1";

/** Event families from docs/05. Later milestones attach typed payload schemas to their events. */
export const EVENT_TYPES = [
  "run.started",
  "order.intent_created",
  "challenge.issued",
  "buyer.authorization_prepared",
  "payment.submission_started",
  "payment.simulated_settlement",
  "payment.chain_confirmed",
  "payment.unresolved",
  "payment.reconciled",
  "order.admitted",
  "queue.notification_published",
  "worker.attempt_claimed",
  "worker.checkpoint_reached",
  "worker.process_exited",
  "worker.attempt_abandoned",
  "worker.attempt_failed",
  "worker.retry_started",
  "worker.stale_completion_rejected",
  "order.failed",
  "result.published",
  "result.retrieved",
  "scenario.armed",
  "scenario.applied",
  "scenario.refused",
  "run.completed",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export const ENTITY_TYPES = ["run", "order", "payment", "attempt", "result", "scenario", "buyer", "queue", "worker"] as const;
export type EntityType = (typeof ENTITY_TYPES)[number];

export const EVENT_ACTORS = ["operator", "api", "buyer", "dispatcher", "reconciler", "worker", "supervisor"] as const;
export type EventActor = (typeof EVENT_ACTORS)[number];

const reference = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

/** An event as a domain transaction submits it. Sequence, mode and time come from the database. */
export const newEventSchema = z
  .object({
    eventType: z.enum(EVENT_TYPES),
    entityType: z.enum(ENTITY_TYPES),
    entityId: reference,
    correlationId: reference.nullable().default(null),
    actor: z.enum(EVENT_ACTORS),
    data: z.custom<SafeObject>(value => {
      try {
        assertSafePayload(value);
        return true;
      } catch {
        return false;
      }
    }, "unsafe event payload"),
  })
  .strict();

export type NewEvent = z.input<typeof newEventSchema>;

/** The committed event as readers and the trace export see it (docs/05 envelope). */
export interface EventEnvelope {
  schemaVersion: typeof TRACE_SCHEMA_VERSION;
  runId: string;
  seq: number;
  timestamp: string;
  actor: EventActor;
  eventType: EventType;
  entityType: EntityType;
  entityId: string;
  correlationId: string | null;
  paymentMode: (typeof PAYMENT_MODES)[number];
  data: SafeObject;
}
