import { z } from "zod";
import { CHECKPOINT_NAMES, LIMITS, PAYMENT_MODES } from "./constants.ts";
import { ENTITY_TYPES, EVENT_ACTORS, EVENT_TYPES, TRACE_SCHEMA_VERSION, type EventEnvelope } from "./events.ts";
import { assertSafePayload } from "./safe-payload.ts";

/**
 * The shared event-data allowlist (M6, ADR-066). The dashboard's display projection and the trace
 * export both pass every event's `data` through `projectEventData`, so a recorded trace carries
 * exactly what the live timeline showed and nothing else. A key reaches either surface only when it is
 * listed here; adding a field to an event does not export it.
 */
export const EVENT_DATA_ALLOWLIST = [
  "byteLength", "checkpoint", "childPid", "childSequence", "control", "copies", "currentGeneration",
  "dispatchAttempts", "executionState", "exitCode", "exitSignal", "final", "generation", "observedAt",
  "outcome", "owner", "paymentMode", "paymentState", "queueRetryCount", "reason", "releasedBy", "resumed",
  "simulated", "supersededBy",
] as const;
const ALLOWED = new Set<string>(EVENT_DATA_ALLOWLIST);

/**
 * A projected string is a plain token: codes, states, checkpoint names, identifiers and ISO times.
 * Spaces, slashes, backslashes, quotes, `@` and `=` are refused, so no URL, local path, header value,
 * cookie pair or prose can pass, whatever key it sits under.
 */
const PLAIN_TOKEN = /^[A-Za-z0-9_.:+-]{0,160}$/;

/**
 * A token or key is one long unbroken alphanumeric run; a code, state or identifier is not. Every
 * allowlisted string is refused if it carries one, which catches the `C:secrets.json`-style values
 * that the charset above cannot (ADR-069).
 */
const LONG_RUN = /[A-Za-z0-9]{24,}/;

/** The closed vocabularies the event writers use. A value outside them is withheld, never exported. */
export const EVENT_REASONS = [
  "attempts_exhausted", "barrier_obsolete", "barrier_released", "barrier_timeout", "checkpoint_already_released",
  "checkpoint_already_used", "checkpoint_claimed_by_kill", "checkpoint_not_reached", "child_running",
  "control_already_armed", "control_not_armed", "gave_up", "invalid_request", "lab_controls_local_only",
  "lab_response_drop_unrecorded", "lab_response_dropped", "login_refused", "not_found", "order_exists",
  "queue_exhausted", "queue_exhausted_before_claim", "run_not_active", "run_not_found",
  "runtime_role_too_privileged", "schema_not_migrated", "secret_file_unreadable", "signer_not_allowed",
  "timeout", "unauthorized", "unexpected_response", "unreachable", "unsupported_profile",
] as const;
/** The reason of a control decision or refusal. Writers type their arguments with this, so a new
 *  literal that the export would withhold is a typecheck error rather than a silent omission. */
export type EventReason = (typeof EVENT_REASONS)[number];
const REASON_SET = new Set<string>(EVENT_REASONS);
const LAB_CONTROLS = new Set([
  "purchase", "drop_response", "duplicate_purchase", "crash_worker", "restart_recover", "release_checkpoint",
  "barrier_parked",
]);
const OUTCOMES = new Set([
  "admission_failed", "admitted", "failed_before_claim", "fenced", "lost", "ok", "response_dropped",
  "scan_incomplete", "skipped",
]);
const CHECKPOINTS = new Set<string>(CHECKPOINT_NAMES);

const WORKER_ID = /^w[0-9a-f]{8,16}-\d{1,3}$/;
const UUID_ONLY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const STATE = /^[A-Z][A-Z0-9_]{1,40}$/;
const SNAKE = /^[a-z][a-z0-9_]{1,63}$/;
const SIGNAL = /^SIG[A-Z0-9]{2,12}$/;
const TIMESTAMP_ONLY = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** Per-key rules for the allowlisted string fields: a closed value, a shape, or an identifier form. */
const STRING_RULES: Record<string, (value: string) => boolean> = {
  checkpoint: value => CHECKPOINTS.has(value),
  control: value => LAB_CONTROLS.has(value),
  outcome: value => OUTCOMES.has(value),
  reason: value => REASON_SET.has(value),
  paymentState: value => STATE.test(value),
  executionState: value => STATE.test(value),
  paymentMode: value => PAYMENT_MODES.includes(value as (typeof PAYMENT_MODES)[number]),
  releasedBy: value => value === "operator" || WORKER_ID.test(value) || UUID_ONLY.test(value),
  owner: value => WORKER_ID.test(value) || UUID_ONLY.test(value),
  observedAt: value => TIMESTAMP_ONLY.test(value),
  exitSignal: value => SIGNAL.test(value),
};

export type ProjectedData = Record<string, string | number | boolean | null>;

/** One allowlisted field holds a value the export may carry: right type, right shape, no token run. */
export function isProjectableField(key: string, value: unknown): boolean {
  if (!ALLOWED.has(key)) return false;
  if (value === null || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isSafeInteger(value);
  if (typeof value !== "string") return false;
  if (!PLAIN_TOKEN.test(value) || LONG_RUN.test(value)) return false;
  const rule = STRING_RULES[key];
  return rule === undefined ? SNAKE.test(value) || STATE.test(value) || TIMESTAMP_ONLY.test(value) : rule(value);
}

/** Allowlisted scalar fields of one event, and how many fields were withheld. */
export function projectEventData(data: Record<string, unknown>): { data: ProjectedData; omittedFields: number } {
  const kept: ProjectedData = {};
  let omitted = 0;
  for (const [key, value] of Object.entries(data)) {
    if (isProjectableField(key, value)) kept[key] = value as string | number | boolean | null;
    else omitted += 1;
  }
  try {
    assertSafePayload(kept);
  } catch {
    // A value that fails the tripwire withholds the whole payload rather than part of it.
    return { data: {}, omittedFields: omitted + Object.keys(kept).length };
  }
  return { data: kept, omittedFields: omitted };
}

export interface TraceEvent {
  schemaVersion: typeof TRACE_SCHEMA_VERSION;
  runId: string;
  seq: number;
  timestamp: string;
  actor: EventEnvelope["actor"];
  eventType: EventEnvelope["eventType"];
  entityType: EventEnvelope["entityType"];
  entityId: string;
  correlationId: string | null;
  paymentMode: EventEnvelope["paymentMode"];
  data: ProjectedData;
  omittedFields: number;
}

export interface TraceFile {
  schemaVersion: typeof TRACE_SCHEMA_VERSION;
  runId: string;
  paymentMode: EventEnvelope["paymentMode"];
  /** True for the simulated adapter: a simulated trace is never chain evidence. */
  simulated: boolean;
  runState: "ACTIVE" | "COMPLETED" | "ABANDONED";
  eventCount: number;
  lastSeq: number;
  events: TraceEvent[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
/** Entity references as the events table stores them, minus anything key- or credential-shaped. */
const reference = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).refine(value => !/[0-9a-fA-F]{32,}/.test(value) && !/f402_/i.test(value));
const scalar = z.union([z.string().regex(PLAIN_TOKEN), z.number().int().refine(Number.isSafeInteger), z.boolean(), z.null()]);

/**
 * The only entity-id shapes the event writer emits: a row's own uuid, a worker's `w<hex>-<generation>`
 * id, and the closed set of lab scenario/control names. A token, key or free-text value passes the
 * charset rule above, so the entity fields need this closed form as well: they are copied into the
 * export unchanged and are not covered by the `data` allowlist.
 */
const SCENARIO_ENTITY_IDS = new Set([
  "purchase", "drop_response", "duplicate_purchase", "crash_worker", "restart_recover", "release_checkpoint",
]);

function isEntityReference(entityType: string, value: string): boolean {
  if (entityType === "worker") return WORKER_ID.test(value);
  if (entityType === "scenario") return UUID.test(value) || SCENARIO_ENTITY_IDS.has(value);
  return UUID.test(value);
}

const traceEventSchema = z.object({
  schemaVersion: z.literal(TRACE_SCHEMA_VERSION),
  runId: z.string().regex(UUID),
  seq: z.number().int().min(1).refine(Number.isSafeInteger),
  timestamp: z.string().regex(TIMESTAMP),
  actor: z.enum(EVENT_ACTORS),
  eventType: z.enum(EVENT_TYPES),
  entityType: z.enum(ENTITY_TYPES),
  entityId: reference,
  correlationId: reference.nullable(),
  paymentMode: z.enum(PAYMENT_MODES),
  data: z.record(z.string(), scalar),
  omittedFields: z.number().int().min(0).max(1000),
}).strict();

const traceFileSchema = z.object({
  schemaVersion: z.literal(TRACE_SCHEMA_VERSION),
  runId: z.string().regex(UUID),
  paymentMode: z.enum(PAYMENT_MODES),
  simulated: z.boolean(),
  runState: z.enum(["ACTIVE", "COMPLETED", "ABANDONED"]),
  eventCount: z.number().int().min(0),
  lastSeq: z.number().int().min(0),
  events: z.array(z.unknown()),
}).strict();

/** Builds the public trace from a run's committed events, already in seq order. */
export function buildTrace(run: { runId: string; paymentMode: TraceFile["paymentMode"]; state: TraceFile["runState"] }, events: readonly EventEnvelope[]): TraceFile {
  return {
    schemaVersion: TRACE_SCHEMA_VERSION,
    runId: run.runId,
    paymentMode: run.paymentMode,
    simulated: run.paymentMode === "simulated",
    runState: run.state,
    eventCount: events.length,
    lastSeq: events.at(-1)?.seq ?? 0,
    events: events.map(event => {
      const projected = projectEventData(event.data);
      return {
        schemaVersion: TRACE_SCHEMA_VERSION, runId: event.runId, seq: event.seq, timestamp: event.timestamp, actor: event.actor,
        eventType: event.eventType, entityType: event.entityType, entityId: event.entityId, correlationId: event.correlationId,
        paymentMode: event.paymentMode, data: projected.data, omittedFields: projected.omittedFields,
      };
    }),
  };
}

/** Canonical bytes of an export: compact JSON with a trailing newline. */
export function serializeTrace(trace: TraceFile): string {
  return `${JSON.stringify(trace)}\n`;
}

export type TraceRejection =
  | "too_large" | "not_json" | "version_mismatch" | "shape" | "unlisted_field" | "foreign_run" | "mode_mismatch" | "sequence" | "count_mismatch" | "unsafe_text" | "not_canonical";

export type TraceCheck = { ok: true; trace: TraceFile } | { ok: false; reason: TraceRejection; at: string };

/**
 * Credential, URL and local-path shapes the whole serialized file must not contain. The field rules
 * above already exclude them; this scan is the independent second check on the bytes themselves.
 */
const UNSAFE_TEXT: [string, RegExp][] = [
  ["credential prefix", /f402_/i],
  ["bearer value", /bearer\s/i],
  ["url", /[a-z][a-z0-9+.-]*:\/\//i],
  ["backslash", /\\/],
  ["drive path", /\b[A-Za-z]:\//],
  ["pem block", /-----BEGIN/],
  ["hex run", /[0-9a-fA-F]{64,}/],
];

/** Finds the first unsafe shape in serialized text, naming the rule and never the value. */
export function scanTraceText(text: string): string | null {
  return UNSAFE_TEXT.find(([, pattern]) => pattern.test(text))?.[0] ?? null;
}

/**
 * Validates an exported trace: bounded size, schema version, exact shape, allowlisted data keys, run
 * identity (and the expected run, when given), payment mode, gapless sequence from 1, counts, and a
 * scan of the serialized bytes. Rejections name a rule and a location, never a value.
 */
export function validateTrace(input: unknown, expected: { runId?: string; text?: string } = {}): TraceCheck {
  const text = expected.text ?? (() => { try { return JSON.stringify(input); } catch { return undefined; } })();
  if (text === undefined) return { ok: false, reason: "not_json", at: "file" };
  if (new TextEncoder().encode(text).length > LIMITS.traceExportBytes) return { ok: false, reason: "too_large", at: "file" };
  if (typeof input !== "object" || input === null || Array.isArray(input)) return { ok: false, reason: "shape", at: "file" };
  if ((input as { schemaVersion?: unknown }).schemaVersion !== TRACE_SCHEMA_VERSION) return { ok: false, reason: "version_mismatch", at: "file.schemaVersion" };
  const file = traceFileSchema.safeParse(input);
  if (!file.success) return { ok: false, reason: "shape", at: `file.${file.error.issues[0]?.path.join(".") ?? ""}` };
  if (expected.runId !== undefined && file.data.runId !== expected.runId) return { ok: false, reason: "foreign_run", at: "file.runId" };
  if (file.data.simulated !== (file.data.paymentMode === "simulated")) return { ok: false, reason: "mode_mismatch", at: "file.simulated" };
  const events: TraceEvent[] = [];
  for (const [index, raw] of file.data.events.entries()) {
    const at = `events[${index}]`;
    if (typeof raw === "object" && raw !== null && (raw as { schemaVersion?: unknown }).schemaVersion !== TRACE_SCHEMA_VERSION) {
      return { ok: false, reason: "version_mismatch", at: `${at}.schemaVersion` };
    }
    const data = typeof raw === "object" && raw !== null ? (raw as { data?: unknown }).data : undefined;
    if (typeof data === "object" && data !== null) {
      const unlisted = Object.keys(data).find(key => !ALLOWED.has(key));
      if (unlisted !== undefined) return { ok: false, reason: "unlisted_field", at: `${at}.data` };
    }
    const event = traceEventSchema.safeParse(raw);
    if (!event.success) return { ok: false, reason: "shape", at: `${at}.${event.error.issues[0]?.path.join(".") ?? ""}` };
    if (event.data.runId !== file.data.runId) return { ok: false, reason: "foreign_run", at: `${at}.runId` };
    if (event.data.paymentMode !== file.data.paymentMode) return { ok: false, reason: "mode_mismatch", at: `${at}.paymentMode` };
    if (!isEntityReference(event.data.entityType, event.data.entityId)) return { ok: false, reason: "shape", at: `${at}.entityId` };
    if (event.data.correlationId !== null && !UUID.test(event.data.correlationId)) return { ok: false, reason: "shape", at: `${at}.correlationId` };
    if (event.data.seq !== index + 1) return { ok: false, reason: "sequence", at: `${at}.seq` };
    try { assertSafePayload(event.data.data); } catch { return { ok: false, reason: "unsafe_text", at: `${at}.data` }; }
    for (const [key, value] of Object.entries(event.data.data)) {
      if (!isProjectableField(key, value)) return { ok: false, reason: "shape", at: `${at}.data.${key}` };
    }
    events.push(event.data as TraceEvent);
  }
  if (file.data.eventCount !== events.length || file.data.lastSeq !== (events.at(-1)?.seq ?? 0)) return { ok: false, reason: "count_mismatch", at: "file.eventCount" };
  if (scanTraceText(text) !== null) return { ok: false, reason: "unsafe_text", at: "file" };
  const trace = { ...file.data, events } as TraceFile;
  // The bytes on disk must be exactly what the parser would write: duplicate keys, extra whitespace or
  // any other divergence between the file and the parsed view is refused rather than read two ways.
  if (expected.text !== undefined && text !== serializeTrace(trace)) return { ok: false, reason: "not_canonical", at: "file" };
  return { ok: true, trace };
}
