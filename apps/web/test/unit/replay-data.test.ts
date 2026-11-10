import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { serializeTrace, TRACE_SCHEMA_VERSION, type DisplayEvent, type TraceFile } from "@fulfill402/contracts";
import { buildReplayAssets, ReplayBuildError, REPLAY_SOURCES, type ReplaySource } from "../../replay/build-traces.ts";
import { MANIFEST_FILE, parseManifest, REPLAY_MANIFEST_VERSION, serializeManifest, type ReplayScenario } from "../../replay/manifest.ts";
import { INITIAL_PLAYER, keyMoments, playerReducer, positionText, type PlayerAction, type PlayerState } from "../../replay/player.ts";
import { failureText, loadManifest, loadTrace, provenanceLabel, staticTraceSource, toDisplayEvents } from "../../replay/trace-source.ts";
import { connectionText, type ConnectionState } from "../../src/stream.ts";

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const BASE_URL = "http://replay.test/fulfill402/";
const IDS = ["F1", "F2", "F3", "F4-restart-worker", "F4-full-restart"] as const;
const committed = (id: string) => readFileSync(join(REPO_ROOT, "docs/evidence/m6/8e2c65f", `trace-${id}.json`), "utf8");
const parsed = (id: string) => JSON.parse(committed(id)) as TraceFile;
const temporaryDirs: string[] = [];

afterAll(() => {
  for (const dir of temporaryDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const built = buildReplayAssets(REPO_ROOT);
const scenario = (id: string): ReplayScenario => {
  const found = built.manifest.scenarios.find(item => item.id === id);
  if (!found) throw new Error(`no scenario ${id}`);
  return found;
};

/** Canonical bytes of F1 with the second event's seq replaced: well-formed JSON, broken sequence. */
function tamperedF1(): string {
  const trace = parsed("F1");
  trace.events[1]!.seq = 3;
  return serializeTrace(trace);
}

function emptyTrace(runId: string): string {
  return serializeTrace({ schemaVersion: TRACE_SCHEMA_VERSION, runId, paymentMode: "simulated", simulated: true, runState: "ACTIVE", eventCount: 0, lastSeq: 0, events: [] });
}

/** A fetch stub answering every request with one body/status and recording what was asked. */
function stub(answer: () => Response) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return answer();
  }) as typeof fetch;
  return { calls, options: { fetcher, baseUrl: BASE_URL } };
}

const body = (text: string, status = 200) => () => new Response(text, { status });

describe("M6b replay data and build", () => {
  it("buildReplayAssets copies the five committed traces byte for byte and writes a manifest", () => {
    const { manifest, files } = buildReplayAssets(REPO_ROOT);
    expect(files.map(file => file.fileName)).toEqual([...IDS.map(id => `traces/${id}.json`), MANIFEST_FILE]);
    for (const id of IDS) expect(files.find(file => file.fileName === `traces/${id}.json`)!.text).toBe(committed(id));
    expect(files.at(-1)!.text).toBe(serializeManifest(manifest));
    expect(manifest.schemaVersion).toBe(REPLAY_MANIFEST_VERSION);
    expect(manifest.scenarios.map(item => item.id)).toEqual([...IDS]);
    for (const item of manifest.scenarios) {
      expect(item).toMatchObject({ provenance: "simulated", paymentMode: "simulated", revision: "8e2c65f", file: `traces/${item.id}.json` });
      expect(item.runId).toBe(parsed(item.id).runId);
    }
    // F4-restart-worker continued the F3 run, so the two scenarios share one run id.
    expect(scenario("F3").runId).toBe(scenario("F4-restart-worker").runId);
    expect(scenario("F3").runId).not.toBe(scenario("F1").runId);
  });

  it("buildReplayAssets refuses a tampered, unreadable, outside or mislabelled source with a named rule", () => {
    const root = mkdtempSync(join(tmpdir(), "f402-m6b-replay-"));
    temporaryDirs.push(root);
    mkdirSync(join(root, "docs/evidence/t"), { recursive: true });
    writeFileSync(join(root, "docs/evidence/t/trace-F1.json"), tamperedF1());
    writeFileSync(join(root, "docs/evidence/t/trace-F2.json"), committed("F2"));
    writeFileSync(join(root, "outside.json"), committed("F3"));
    const base = REPLAY_SOURCES[0]!;
    const source = (patch: Partial<ReplaySource>): ReplaySource[] => [{ ...base, ...patch }];
    const cases: [readonly ReplaySource[], string][] = [
      [source({ source: "docs/evidence/t/trace-F1.json" }), "replay:build: F1: invalid (sequence at events[1].seq)"],
      [source({ source: "docs/evidence/t/missing.json" }), "replay:build: F1: unreadable"],
      [source({ source: "../outside.json" }), "replay:build: F1: source outside docs/evidence"],
      [source({ source: "outside.json" }), "replay:build: F1: source outside docs/evidence"],
      [source({ id: "F2", source: "docs/evidence/t/trace-F2.json", provenance: "testnet_verified" }), "replay:build: F2: provenance mismatch"],
      [[...source({ id: "F2", source: "docs/evidence/t/trace-F2.json" }), ...source({ id: "F2", source: "docs/evidence/t/trace-F2.json" })], "replay:build: F2: duplicate id"],
      [[], "replay:build: no recorded runs to replay"],
    ];
    for (const [sources, message] of cases) {
      let thrown: unknown;
      try {
        buildReplayAssets(root, sources);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(ReplayBuildError);
      expect((thrown as Error).name).toBe("ReplayBuildError");
      expect((thrown as Error).message).toBe(message);
      for (const id of ["F1", "F2", "F3"]) expect((thrown as Error).message).not.toContain(parsed(id).runId);
      expect((thrown as Error).message).not.toContain("schemaVersion");
    }
  });

  it("parseManifest accepts the built manifest and refuses extra keys, bad ids, mismatched file paths and contradicting provenance", () => {
    const manifest = JSON.parse(serializeManifest(built.manifest)) as typeof built.manifest;
    expect(parseManifest(manifest)).toEqual({ ok: true, manifest });
    const first = manifest.scenarios[0]!;
    const withFirst = (patch: Record<string, unknown>) => ({ ...manifest, scenarios: [{ ...first, ...patch }, ...manifest.scenarios.slice(1)] });
    expect(parseManifest({ ...manifest, extra: true })).toEqual({ ok: false, at: "manifest" });
    expect(parseManifest({ ...manifest, schemaVersion: "fulfill402.replay-manifest.v2" })).toEqual({ ok: false, at: "manifest.schemaVersion" });
    expect(parseManifest(withFirst({ id: "F 1" }))).toEqual({ ok: false, at: "scenarios[0].id" });
    expect(parseManifest(withFirst({ file: "traces/other.json" }))).toEqual({ ok: false, at: "scenarios[0].file" });
    expect(parseManifest(withFirst({ provenance: "testnet_verified" }))).toEqual({ ok: false, at: "scenarios[0].provenance" });
    expect(parseManifest(withFirst({ paymentMode: "base-sepolia" }))).toEqual({ ok: false, at: "scenarios[0].provenance" });
    expect(parseManifest(withFirst({ title: "see https://example.invalid" }))).toEqual({ ok: false, at: "scenarios[0].title" });
    expect(parseManifest(withFirst({ summary: "<script>" }))).toEqual({ ok: false, at: "scenarios[0].summary" });
    expect(parseManifest(withFirst({ runId: first.runId.toUpperCase() }))).toEqual({ ok: false, at: "scenarios[0].runId" });
    expect(parseManifest(withFirst({ extra: 1 }))).toEqual({ ok: false, at: "scenarios[0]" });
    expect(parseManifest({ ...manifest, scenarios: [first, first] })).toEqual({ ok: false, at: "scenarios[1].id" });
    expect(parseManifest({ ...manifest, scenarios: Array.from({ length: 51 }, () => first) })).toEqual({ ok: false, at: "manifest.scenarios" });
    expect(parseManifest([])).toEqual({ ok: false, at: "manifest" });
    expect(parseManifest({ schemaVersion: REPLAY_MANIFEST_VERSION, scenarios: [] })).toEqual({ ok: true, manifest: { schemaVersion: REPLAY_MANIFEST_VERSION, scenarios: [] } });
  });

  it("loadTrace distinguishes a failed load, an invalid file and an empty run", async () => {
    const f1 = scenario("F1");
    expect(await loadTrace(f1, stub(body("", 404)).options)).toEqual({ kind: "unavailable", status: 404 });
    const thrower = { fetcher: (async () => { throw new TypeError("network"); }) as typeof fetch, baseUrl: BASE_URL };
    expect(await loadTrace(f1, thrower)).toEqual({ kind: "unavailable", status: null });
    expect(await loadTrace(f1, stub(body("not json")).options)).toEqual({ kind: "invalid", reason: "not_json", at: "file" });
    expect(await loadTrace(f1, stub(body(tamperedF1())).options)).toEqual({ kind: "invalid", reason: "sequence", at: "events[1].seq" });
    expect(await loadTrace(f1, stub(body(JSON.stringify(parsed("F1"), null, 2))).options)).toEqual({ kind: "invalid", reason: "not_canonical", at: "file" });
    expect(await loadTrace({ ...f1, runId: scenario("F2").runId }, stub(body(committed("F1"))).options)).toEqual({ kind: "invalid", reason: "foreign_run", at: "file.runId" });
    expect(await loadTrace({ ...f1, paymentMode: "base-sepolia", provenance: "testnet_verified" }, stub(body(committed("F1"))).options))
      .toEqual({ kind: "invalid", reason: "provenance_mismatch", at: "file.paymentMode" });
    const empty = await loadTrace(f1, stub(body(emptyTrace(f1.runId))).options);
    expect(empty.kind === "loaded" && empty.trace.eventCount).toBe(0);
    const real = stub(body(committed("F1")));
    const loaded = await loadTrace(f1, real.options);
    expect(loaded.kind).toBe("loaded");
    expect(loaded.kind === "loaded" && loaded.trace.events.length).toBe(16);
    expect(real.calls).toEqual([{ url: "http://replay.test/fulfill402/traces/F1.json", init: { cache: "no-store", credentials: "omit", redirect: "error" } }]);
  });

  it("loadManifest reports an unavailable or malformed manifest, never an empty one", async () => {
    expect(await loadManifest(stub(body("", 503)).options)).toEqual({ kind: "unavailable", status: 503 });
    expect(await loadManifest(stub(body("{}")).options)).toEqual({ kind: "invalid", reason: "manifest_shape", at: "manifest" });
    expect(await loadManifest(stub(body("<html>")).options)).toEqual({ kind: "invalid", reason: "manifest_shape", at: "manifest" });
    const empty = stub(body(serializeManifest({ schemaVersion: REPLAY_MANIFEST_VERSION, scenarios: [] })));
    const result = await loadManifest(empty.options);
    expect(result.kind === "loaded" && result.manifest.scenarios.length).toBe(0);
    expect(empty.calls.map(call => call.url)).toEqual(["http://replay.test/fulfill402/traces/index.json"]);
  });

  it("staticTraceSource drives the shared recordedSource seam", async () => {
    const delivered: DisplayEvent[][] = [];
    const states: ConnectionState[] = [];
    const stop = staticTraceSource(parsed("F1")).start({ onEvents: events => delivered.push(events), onState: state => states.push(state) });
    await new Promise(resolve => setTimeout(resolve, 0));
    stop();
    expect(delivered).toHaveLength(1);
    expect(delivered[0]!.map(event => event.seq)).toEqual(Array.from({ length: 16 }, (_, index) => index + 1));
    for (const event of delivered[0]!) expect(Object.hasOwn(event, "schemaVersion")).toBe(false);
    expect(delivered[0]).toEqual(toDisplayEvents(parsed("F1")));
    expect(states).toEqual([{ kind: "recorded", events: 16 }]);
    expect(connectionText(states[0]!)).toBe("Recorded run — read only (16 events)");
  });

  it("playerReducer plays, pauses, scrubs and steps within bounds", () => {
    const run = (state: PlayerState, ...actions: PlayerAction[]) => actions.reduce(playerReducer, state);
    const ready = run(INITIAL_PLAYER, { type: "reset", total: 3 });
    expect(ready).toEqual({ total: 3, position: 0, playing: false });
    const ended = run(ready, { type: "play" }, { type: "tick" }, { type: "tick" }, { type: "tick" });
    expect(ended).toEqual({ total: 3, position: 3, playing: false });
    expect(run(ended, { type: "tick" })).toBe(ended);
    expect(run(ended, { type: "play" })).toEqual({ total: 3, position: 0, playing: true });
    expect(run(ready, { type: "play" }, { type: "seek", position: 99 })).toEqual({ total: 3, position: 3, playing: false });
    expect(run(ready, { type: "seek", position: -1 }).position).toBe(0);
    expect(run(ready, { type: "seek", position: 1.6 }).position).toBe(2);
    expect(run(ready, { type: "seek", position: Number.NaN })).toBe(ready);
    expect(run(ready, { type: "step", delta: -1 })).toEqual(ready);
    expect(run(ended, { type: "step", delta: 1 }).position).toBe(3);
    expect(run(ready, { type: "play" }, { type: "step", delta: 1 })).toEqual({ total: 3, position: 1, playing: false });
    expect(run(ready, { type: "pause" })).toBe(ready);
    expect(run(INITIAL_PLAYER, { type: "play" })).toBe(INITIAL_PLAYER);
    expect(run(ready, { type: "seek", position: 2 }, { type: "reset", total: -4 })).toEqual(INITIAL_PLAYER);
    expect(positionText({ total: 3, position: 2, playing: false })).toBe("Showing 2 of 3 events");
  });

  it("keyMoments marks the recorded scenario moments of the committed traces", () => {
    const moments = (id: string) => keyMoments(toDisplayEvents(parsed(id))).map(moment => `${moment.id}@${moment.position}`);
    expect(moments("F1")).toEqual(["paid_admission@8", "drop_response@12", "result_published@16"]);
    expect(moments("F2")).toEqual(["duplicate_purchase@4", "paid_admission@10", "result_published@14"]);
    expect(moments("F3")).toEqual(["paid_admission@7", "crash_worker@12", "worker_exit@13"]);
    expect(moments("F4-restart-worker")).toEqual(["paid_admission@7", "crash_worker@12", "worker_exit@13", "restart_recover@16", "retry_started@18", "result_published@21"]);
    const labels = keyMoments(toDisplayEvents(parsed("F1"))).map(moment => moment.label);
    expect(labels).toEqual(["Paid admission", "Response dropped (F1)", "Result published"]);
  });

  it("provenanceLabel and failureText keep simulated, testnet, failed and invalid apart", () => {
    expect(provenanceLabel("simulated")).toBe("SIMULATED PAYMENTS — not chain evidence");
    expect(provenanceLabel("testnet_verified")).toBe("BASE SEPOLIA TESTNET — verified testnet run");
    const missing = failureText("Recorded run F1", { kind: "unavailable", status: 404 });
    expect(missing).toContain("(HTTP 404)");
    expect(missing).toContain("not an empty replay");
    expect(failureText("Recorded run F1", { kind: "unavailable", status: null })).toContain("(network error)");
    expect(failureText("Recorded run F1", { kind: "invalid", reason: "sequence", at: "events[1].seq" }))
      .toBe("Recorded run F1 is invalid (sequence at events[1].seq) and is not shown.");
  });
});
