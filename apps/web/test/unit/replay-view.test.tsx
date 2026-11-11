import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { serializeTrace, type TraceFile } from "@fulfill402/contracts";
import { REPLAY_MANIFEST_VERSION, type ReplayScenario } from "../../replay/manifest.ts";
import { ReplayView, type ReplayViewProps } from "../../replay/Replay.tsx";
import { toDisplayEvents } from "../../replay/trace-source.ts";

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const trace = JSON.parse(readFileSync(`${REPO_ROOT}docs/evidence/m6/8e2c65f/trace-F1.json`, "utf8")) as TraceFile;
const events = toDisplayEvents(trace);
const emptyTrace: TraceFile = JSON.parse(serializeTrace({ ...trace, eventCount: 0, lastSeq: 0, events: [] })) as TraceFile;

const scenario: ReplayScenario = {
  id: "F1", title: "F1 — Response lost after paid admission", summary: "The API dropped the HTTP response after admission committed.",
  file: "traces/F1.json", runId: trace.runId, paymentMode: "simulated", provenance: "simulated", revision: "8e2c65f",
};
const testnet: ReplayScenario = { ...scenario, id: "T1", file: "traces/T1.json", paymentMode: "base-sepolia", provenance: "testnet_verified" };
const loadedManifest = (scenarios: ReplayScenario[] = [scenario]): ReplayViewProps["manifest"] =>
  ({ kind: "loaded", manifest: { schemaVersion: REPLAY_MANIFEST_VERSION, scenarios } });

const noop = () => undefined;
const base: ReplayViewProps = {
  manifest: loadedManifest(), scenarioId: "F1", trace: { kind: "loading" }, connection: null, events: [],
  player: { total: 0, position: 0, playing: false }, selected: null,
  onPlay: noop, onPause: noop, onSeek: noop, onStep: noop, onSelect: noop,
};
const render = (patch: Partial<ReplayViewProps>) => renderToStaticMarkup(<ReplayView {...base} {...patch} />);
const playing = (position: number): Partial<ReplayViewProps> => ({
  trace: { kind: "loaded", trace }, events, connection: { kind: "recorded", events: 16 }, player: { total: 16, position, playing: false },
});

/** The text of the first element carrying this data-testid, tags stripped. */
function testId(html: string, id: string): string {
  const match = new RegExp(`data-testid="${id}"[^>]*>(.*?)</`).exec(html);
  if (!match) throw new Error(`no element ${id}`);
  return match[1]!.replace(/<[^>]+>/g, "");
}
const stateOf = (html: string, id: string) => new RegExp(`data-testid="${id}" data-state="([a-z_]*)"`).exec(html)?.[1];
const playTag = (html: string) => /<button[^>]*data-testid="play"[^>]*>/.exec(html)![0];

describe("M6b replay view", () => {
  it("every state carries the read-only label and no live surface", () => {
    const states: Partial<ReplayViewProps>[] = [
      { manifest: { kind: "loading" } },
      { manifest: { kind: "unavailable", status: 503 } },
      { trace: { kind: "loading" } },
      { trace: { kind: "unavailable", status: 404 } },
      { trace: { kind: "invalid", reason: "sequence", at: "events[1].seq" } },
      { trace: { kind: "loaded", trace: emptyTrace }, connection: { kind: "recorded", events: 0 } },
      playing(5),
    ];
    for (const state of states) {
      const html = render(state);
      expect(testId(html, "mode-label")).toBe("Recorded run — read only");
      expect(html).not.toContain("/api/");
      expect(html).not.toContain("<form");
      expect(html).not.toContain('type="password"');
      expect(html.match(/<input/g) ?? []).toHaveLength(html.includes("data-testid=\"scrubber\"") ? 1 : 0);
      for (const href of html.match(/href="[^"]*"/g) ?? []) expect(href).toMatch(/^href="#[A-Za-z0-9-]+"$/);
    }
  });

  it.each([
    { name: "loading", trace: { kind: "loading" }, label: "Loading recorded run F1…", unknown: true },
    { name: "unavailable", trace: { kind: "unavailable", status: 404 }, label: "Recorded run F1 could not be loaded (HTTP 404). This is a failed load, not an empty replay.", unknown: true },
    { name: "invalid", trace: { kind: "invalid", reason: "sequence", at: "events[1].seq" }, label: "Recorded run F1 is invalid (sequence at events[1].seq) and is not shown.", unknown: true },
    { name: "empty", trace: { kind: "loaded", trace: emptyTrace }, label: "Showing 0 of 0 events", unknown: false },
  ] satisfies { name: string; trace: ReplayViewProps["trace"]; label: string; unknown: boolean }[])("the $name player labels its known or unknown total honestly", ({ trace, label, unknown }) => {
    const html = render({ trace });
    expect(testId(html, "position")).toBe(label);
    expect(html).toContain(`aria-valuetext="${label}"`);
    if (unknown) {
      expect(testId(html, "event-total")).toBe("unknown");
      expect(html).not.toContain("0 of 0");
    } else {
      expect(testId(html, "event-total")).toBe("0");
    }
  });

  it("a failed load is not an empty run and unknown is not zero", () => {
    const html = render({ trace: { kind: "unavailable", status: 404 } });
    expect(stateOf(html, "trace-state")).toBe("unavailable");
    expect(testId(html, "trace-state")).toContain("could not be loaded (HTTP 404)");
    expect(testId(html, "run-id")).toBe("unknown");
    expect(testId(html, "event-total")).toBe("unknown");
    expect(html).not.toContain("has no events");
    expect(playTag(html)).toContain("disabled");
  });

  it("an invalid file is reported invalid", () => {
    const html = render({ trace: { kind: "invalid", reason: "sequence", at: "events[1].seq" } });
    expect(stateOf(html, "trace-state")).toBe("invalid");
    expect(testId(html, "trace-state")).toBe("Recorded run F1 is invalid (sequence at events[1].seq) and is not shown.");
    expect(html).not.toContain('<ol class="timeline"');
    expect(testId(html, "event-total")).toBe("unknown");
  });

  it("an empty trace is an empty run", () => {
    const html = render({ trace: { kind: "loaded", trace: emptyTrace }, connection: { kind: "recorded", events: 0 } });
    expect(stateOf(html, "trace-state")).toBe("empty");
    expect(testId(html, "trace-state")).toBe("Recorded run F1 has no events.");
    expect(testId(html, "event-total")).toBe("0");
    expect(playTag(html)).toContain("disabled");
    expect(html).not.toContain("No committed events received yet.");
  });

  it("playback position decides what the shared timeline shows", () => {
    const start = render(playing(0));
    expect(testId(start, "at-start")).toBe("Playback is at the start: press Play or drag the scrubber.");
    expect(start).not.toContain("No committed events received yet.");
    expect(start).not.toContain('<ol class="timeline"');
    expect(playTag(start)).not.toContain("disabled");

    const five = render(playing(5));
    expect([...five.matchAll(/<li data-seq="(\d+)"/g)].map(match => match[1])).toEqual(["1", "2", "3", "4", "5"]);
    expect(testId(five, "position")).toBe("Showing 5 of 16 events");
    expect(testId(five, "connection")).toBe("Recorded run — read only (16 events)");
    expect(testId(five, "event-total")).toBe("16");
    expect(testId(five, "run-id")).toBe(trace.runId);
    for (const id of ["paid_admission", "drop_response", "result_published"]) expect(five).toContain(`data-testid="moment-${id}"`);
    expect(testId(five, "moment-drop_response")).toBe("Jump to: Response dropped (F1)");

    const inspected = render({ ...playing(5), selected: 8 });
    expect(inspected).toContain("Select an event to inspect");
    expect(render({ ...playing(5), selected: 4 })).toContain("<dt>Event id (seq)</dt><dd>4</dd>");
  });

  it("simulated and verified testnet traces are labelled differently", () => {
    const simulated = render({});
    expect(simulated).toMatch(/data-testid="provenance" data-provenance="simulated"[^>]*>SIMULATED PAYMENTS — not chain evidence</);
    const verified = render({ manifest: loadedManifest([testnet]), scenarioId: "T1" });
    expect(verified).toMatch(/data-testid="provenance" data-provenance="testnet_verified"[^>]*>BASE SEPOLIA TESTNET — verified testnet run</);
    expect(verified).not.toContain("SIMULATED PAYMENTS — not chain evidence");
    expect(verified).not.toMatch(/data-testid="provenance"[^>]*class="[^"]*simulated/);
  });

  it("manifest states are honest", () => {
    const loading = render({ manifest: { kind: "loading" } });
    expect(stateOf(loading, "manifest-state")).toBe("loading");
    expect(testId(loading, "manifest-state")).toBe("Loading the recorded runs…");
    const unavailable = render({ manifest: { kind: "unavailable", status: 503 } });
    expect(stateOf(unavailable, "manifest-state")).toBe("unavailable");
    expect(testId(unavailable, "manifest-state")).toContain("(HTTP 503)");
    expect(unavailable).not.toContain("<nav");
    const empty = render({ manifest: loadedManifest([]), scenarioId: null });
    expect(stateOf(empty, "manifest-state")).toBe("empty");
    expect(testId(empty, "manifest-state")).toBe("This replay contains no recorded runs.");
    expect(empty).not.toContain("<nav");
    const unknown = render({ scenarioId: "nope", trace: null });
    expect(stateOf(unknown, "trace-state")).toBe("not_found");
    expect(testId(unknown, "trace-state")).toBe("No recorded run named nope in this replay.");
    expect(testId(render({}), "scenario-F1")).toBe("F1 — Response lost after paid admission");
    expect(render({})).toMatch(/data-testid="scenario-F1" href="#F1" aria-current="page"/);
  });
});
