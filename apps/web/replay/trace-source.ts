import { LIMITS, validateTrace, type DisplayEvent, type TraceFile, type TraceRejection } from "@fulfill402/contracts";
import { recordedSource, type TimelineSource } from "../src/stream.ts";
import { MANIFEST_FILE, parseManifest, type Provenance, type ReplayManifest, type ReplayScenario } from "./manifest.ts";

/**
 * Static data source of the replay (ADR-057 seam). Loads the manifest and one trace file relative to
 * the page, validates the trace with the export validator on its exact bytes, and only then hands the
 * events to the shared Timeline through recordedSource. A failed load, an invalid file and an empty run
 * are three different outcomes; none is reported as zero events.
 */
export type LoadFailure =
  | { kind: "unavailable"; status: number | null }
  | { kind: "invalid"; reason: TraceRejection | "manifest_shape" | "provenance_mismatch"; at: string };

export type ManifestResult = LoadFailure | { kind: "loaded"; manifest: ReplayManifest };
export type TraceResult = LoadFailure | { kind: "loaded"; trace: TraceFile };

export interface LoadOptions {
  fetcher?: typeof fetch;
  baseUrl?: string;
}

/** Same-origin static files only: no cookies, no cache, and a redirect is a failure rather than a hop. */
const FETCH_INIT: RequestInit = { cache: "no-store", credentials: "omit", redirect: "error" };

/** Fetches one static file as text; a thrown fetch or body read is unavailable(null), a non-2xx its status. */
async function fetchText(path: string, options: LoadOptions | undefined): Promise<{ text: string } | LoadFailure> {
  const fetcher = options?.fetcher ?? ((input, init) => fetch(input, init));
  const url = new URL(path, options?.baseUrl ?? document.baseURI).href;
  let response: Response;
  try {
    response = await fetcher(url, { ...FETCH_INIT });
  } catch {
    return { kind: "unavailable", status: null };
  }
  if (!response.ok) return { kind: "unavailable", status: response.status };
  try {
    return { text: await response.text() };
  } catch {
    return { kind: "unavailable", status: null };
  }
}

export async function loadManifest(options?: LoadOptions): Promise<ManifestResult> {
  const fetched = await fetchText(MANIFEST_FILE, options);
  if (!("text" in fetched)) return fetched;
  let parsed: unknown;
  try {
    parsed = JSON.parse(fetched.text);
  } catch {
    return { kind: "invalid", reason: "manifest_shape", at: "manifest" };
  }
  const check = parseManifest(parsed);
  return check.ok ? { kind: "loaded", manifest: check.manifest } : { kind: "invalid", reason: "manifest_shape", at: check.at };
}

export async function loadTrace(scenario: ReplayScenario, options?: LoadOptions): Promise<TraceResult> {
  const fetched = await fetchText(scenario.file, options);
  if (!("text" in fetched)) return fetched;
  const { text } = fetched;
  if (new TextEncoder().encode(text).length > LIMITS.traceExportBytes) return { kind: "invalid", reason: "too_large", at: "file" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { kind: "invalid", reason: "not_json", at: "file" };
  }
  const check = validateTrace(parsed, { text, runId: scenario.runId });
  if (!check.ok) return { kind: "invalid", reason: check.reason, at: check.at };
  const { trace } = check;
  if (trace.paymentMode !== scenario.paymentMode || trace.simulated !== (scenario.provenance === "simulated")) {
    return { kind: "invalid", reason: "provenance_mismatch", at: "file.paymentMode" };
  }
  return { kind: "loaded", trace };
}

/** The renderer's event shape: each trace event without its schemaVersion, in file order. */
export function toDisplayEvents(trace: TraceFile): DisplayEvent[] {
  return trace.events.map(({ schemaVersion: _version, ...event }) => event);
}

export function staticTraceSource(trace: TraceFile): TimelineSource {
  return recordedSource(() => Promise.resolve(toDisplayEvents(trace)));
}

export function provenanceLabel(provenance: Provenance): string {
  return provenance === "simulated" ? "SIMULATED PAYMENTS — not chain evidence" : "BASE SEPOLIA TESTNET — verified testnet run";
}

export function failureText(subject: string, failure: LoadFailure): string {
  if (failure.kind === "invalid") return `${subject} is invalid (${failure.reason} at ${failure.at}) and is not shown.`;
  const cause = failure.status === null ? "network error" : `HTTP ${failure.status}`;
  return `${subject} could not be loaded (${cause}). This is a failed load, not an empty replay.`;
}
