import { readFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";
import { LIMITS, validateTrace } from "@fulfill402/contracts";
import { MANIFEST_FILE, parseManifest, REPLAY_MANIFEST_VERSION, serializeManifest, type Provenance, type ReplayManifest, type ReplayScenario } from "./manifest.ts";

/**
 * replay:build input: the committed evidence traces. Each is re-validated on its exact bytes and copied
 * unchanged into traces/<id>.json beside a manifest; an invalid, unreadable or mislabelled trace fails
 * the build. Nothing is fetched, generated or edited here.
 */
export interface ReplaySource {
  id: string;
  title: string;
  summary: string;
  source: string;
  provenance: Provenance;
  revision: string;
}

const RECORDED_AT = "8e2c65f";
const recorded = (id: string, title: string, summary: string): ReplaySource =>
  ({ id, title, summary, source: `docs/evidence/m6/${RECORDED_AT}/trace-${id}.json`, provenance: "simulated", revision: RECORDED_AT });

export const REPLAY_SOURCES: readonly ReplaySource[] = [
  recorded("F1", "F1 — Response lost after paid admission",
    "The API dropped the HTTP response after admission committed; the buyer recovered the same order and its one result."),
  recorded("F2", "F2 — Duplicate submission",
    "Two concurrent copies of one journaled authorization: one order, one credited settlement, one published result."),
  recorded("F3", "F3 — Worker killed after claim",
    "The supervisor killed the worker child at worker_after_claim and recorded its actual exit; no result was published."),
  recorded("F4-restart-worker", "F4 — Worker restarted and recovered",
    "The F3 run continued: a restarted worker abandoned generation 1 and published the expected result from generation 2."),
  recorded("F4-full-restart", "F4 — Full restart on retained state",
    "API and worker restarted on the retained database and buyer state; generation 2 published the expected result."),
];

export class ReplayBuildError extends Error {
  constructor(message: string) {
    super(`replay:build: ${message}`);
    this.name = "ReplayBuildError";
  }
}

export interface ReplayAssets {
  manifest: ReplayManifest;
  files: { fileName: string; text: string }[];
}

const DEFAULT_REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** Reads, re-validates and labels every source; errors name the id and the rule, never file contents. */
export function buildReplayAssets(repoRoot: string, sources: readonly ReplaySource[] = REPLAY_SOURCES): ReplayAssets {
  if (sources.length === 0) throw new ReplayBuildError("no recorded runs to replay");
  const evidenceRoot = resolve(repoRoot, "docs", "evidence") + sep;
  const seen = new Set<string>();
  const scenarios: ReplayScenario[] = [];
  const files: { fileName: string; text: string }[] = [];
  for (const source of sources) {
    const { id } = source;
    if (seen.has(id)) throw new ReplayBuildError(`${id}: duplicate id`);
    seen.add(id);
    const path = resolve(repoRoot, source.source);
    if (!path.startsWith(evidenceRoot)) throw new ReplayBuildError(`${id}: source outside docs/evidence`);
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch {
      throw new ReplayBuildError(`${id}: unreadable`);
    }
    if (Buffer.byteLength(text, "utf8") > LIMITS.traceExportBytes) throw new ReplayBuildError(`${id}: invalid (too_large at file)`);
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new ReplayBuildError(`${id}: invalid (not_json at file)`);
    }
    const check = validateTrace(parsed, { text });
    if (!check.ok) throw new ReplayBuildError(`${id}: invalid (${check.reason} at ${check.at})`);
    const { trace } = check;
    if (source.provenance === "simulated" ? !trace.simulated : trace.paymentMode !== "base-sepolia") {
      throw new ReplayBuildError(`${id}: provenance mismatch`);
    }
    scenarios.push({ id, title: source.title, summary: source.summary, file: `traces/${id}.json`, runId: trace.runId,
      paymentMode: trace.paymentMode, provenance: source.provenance, revision: source.revision });
    files.push({ fileName: `traces/${id}.json`, text });
  }
  const manifest: ReplayManifest = { schemaVersion: REPLAY_MANIFEST_VERSION, scenarios };
  const check = parseManifest(JSON.parse(serializeManifest(manifest)));
  if (!check.ok) throw new ReplayBuildError(`manifest invalid (${check.at})`);
  files.push({ fileName: MANIFEST_FILE, text: serializeManifest(manifest) });
  return { manifest, files };
}

/** Emits the validated traces and manifest into the replay build; a bad trace fails before bundling. */
export function replayTracesPlugin(options: { repoRoot?: string; sources?: readonly ReplaySource[] } = {}): Plugin {
  let assets: ReplayAssets | undefined;
  return {
    name: "fulfill402-replay-traces",
    apply: "build",
    buildStart() {
      assets = buildReplayAssets(options.repoRoot ?? DEFAULT_REPO_ROOT, options.sources);
    },
    generateBundle() {
      if (!assets) throw new ReplayBuildError("assets were not prepared");
      for (const { fileName, text } of assets.files) this.emitFile({ type: "asset", fileName, source: text });
    },
  };
}
