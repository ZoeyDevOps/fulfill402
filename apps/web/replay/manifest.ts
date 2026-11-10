/**
 * The replay manifest (traces/index.json): the recorded runs a static replay offers, written at build
 * time from committed evidence traces and re-checked in the browser before use.
 */
export const REPLAY_MANIFEST_VERSION = "fulfill402.replay-manifest.v1" as const;
export const MANIFEST_FILE = "traces/index.json";

export type Provenance = "simulated" | "testnet_verified";

export interface ReplayScenario {
  id: string;
  title: string;
  summary: string;
  file: string;
  runId: string;
  paymentMode: "simulated" | "base-sepolia";
  provenance: Provenance;
  revision: string;
}

export interface ReplayManifest {
  schemaVersion: typeof REPLAY_MANIFEST_VERSION;
  scenarios: ReplayScenario[];
}

export type ManifestCheck = { ok: true; manifest: ReplayManifest } | { ok: false; at: string };

const MAX_SCENARIOS = 50;
const SCENARIO_KEYS = ["id", "title", "summary", "file", "runId", "paymentMode", "provenance", "revision"] as const;
const ID = /^[A-Za-z0-9-]{1,40}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const REVISION = /^[0-9a-f]{7,40}$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

/** Display text: bounded, and nothing markup- or link-shaped, since it is rendered beside recorded evidence. */
function isText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length >= 1 && value.length <= max && !/[<>]|:\/\//.test(value);
}

/** Checks one scenario and returns the first failing location, or null. */
function scenarioFailure(raw: unknown, at: string, seen: Set<string>): string | null {
  if (!isPlainObject(raw) || !hasExactKeys(raw, SCENARIO_KEYS)) return at;
  const { id, title, summary, file, runId, paymentMode, provenance, revision } = raw;
  if (typeof id !== "string" || !ID.test(id) || seen.has(id)) return `${at}.id`;
  seen.add(id);
  if (!isText(title, 120)) return `${at}.title`;
  if (!isText(summary, 300)) return `${at}.summary`;
  if (file !== `traces/${id}.json`) return `${at}.file`;
  if (typeof runId !== "string" || !UUID.test(runId)) return `${at}.runId`;
  if (paymentMode !== "simulated" && paymentMode !== "base-sepolia") return `${at}.paymentMode`;
  if (provenance !== (paymentMode === "simulated" ? "simulated" : "testnet_verified")) return `${at}.provenance`;
  if (typeof revision !== "string" || !REVISION.test(revision)) return `${at}.revision`;
  return null;
}

/** Validates a parsed manifest. The first failure wins; `at` names a location, never a value. */
export function parseManifest(input: unknown): ManifestCheck {
  if (!isPlainObject(input) || !hasExactKeys(input, ["schemaVersion", "scenarios"])) return { ok: false, at: "manifest" };
  if (input["schemaVersion"] !== REPLAY_MANIFEST_VERSION) return { ok: false, at: "manifest.schemaVersion" };
  const scenarios = input["scenarios"];
  if (!Array.isArray(scenarios) || scenarios.length > MAX_SCENARIOS) return { ok: false, at: "manifest.scenarios" };
  const seen = new Set<string>();
  for (const [index, raw] of scenarios.entries()) {
    const failure = scenarioFailure(raw, `scenarios[${index}]`, seen);
    if (failure !== null) return { ok: false, at: failure };
  }
  return { ok: true, manifest: input as unknown as ReplayManifest };
}

export function serializeManifest(manifest: ReplayManifest): string {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}
