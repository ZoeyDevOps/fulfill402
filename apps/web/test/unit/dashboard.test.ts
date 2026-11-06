import { describe, expect, it } from "vitest";
import type { DashboardSnapshot, DisplayEvent } from "@fulfill402/contracts";
import { createSseParser, liveSource, mergeEvents, type ConnectionState } from "../../src/stream.ts";
import { buyerRows, controlStates, counterRows, paymentRows, workerRows, type SnapshotState } from "../../src/view.ts";

const RUN = "2a5160f6-5238-4b44-84cc-bc5570209d8c";
const event = (seq: number, runId = RUN): DisplayEvent => ({ seq, runId, eventType: "run.started", actor: "operator", entityType: "run", entityId: "r",
  correlationId: null, timestamp: "2026-11-06T00:00:00.000Z", paymentMode: "simulated", data: {}, omittedFields: 0 });
const frame = (seq: number) => `id: ${seq}\nevent: timeline\ndata: ${JSON.stringify(event(seq))}\n\n`;

const base: DashboardSnapshot = {
  run: { runId: RUN, paymentMode: "simulated", state: "ACTIVE", startedAt: "2026-11-06T00:00:00.000Z" }, cursor: 1, order: null, payment: null, quote: null,
  worker: { latestAttempt: null, process: { kind: "none" } }, result: null,
  counters: { logicalOrders: 0, authorizationsCreated: null, authorizationsBound: 0, creditedSettlements: 0, attempts: 0, publishedResults: 0 },
  lab: { pending: [], dropUsed: false, parkedWorkerBarrier: null },
};
const loaded = (patch: Partial<DashboardSnapshot> = {}): SnapshotState => ({ kind: "loaded", snapshot: { ...base, ...patch } });
const enabled = (state: SnapshotState) => Object.fromEntries(controlStates(state).map(c => [c.id, c.enabled]));
const reason = (state: SnapshotState, id: string) => controlStates(state).find(c => c.id === id)!.reason;

describe("SSE parsing and dedupe", () => {
  it("parses frames split across chunks, ignores comments and joins data lines", () => {
    const parser = createSseParser();
    expect(parser.push(": keep-alive\n\nid: 1\nevent: timeline\nda")).toEqual([]);
    expect(parser.push("ta: a\r\ndata: b\r\n\r\n")).toEqual([{ id: "1", event: "timeline", data: "a\nb" }]);
  });

  it("keeps each seq of the run once, in order, and ignores other runs", () => {
    const merged = mergeEvents(mergeEvents([], [event(2), event(1)], RUN), [event(2), event(3), event(4, "other-run")], RUN);
    expect(merged.map(e => e.seq)).toEqual([1, 2, 3]);
  });
});

describe("live source", () => {
  it("reconnects with Last-Event-ID set to the last applied seq and never re-applies an event", async () => {
    const sent: (string | null)[] = [];
    const bodies = [frame(1) + frame(2), frame(2) + frame(3)];
    const fetcher = (async (_url: string, init?: RequestInit) => {
      sent.push(new Headers(init?.headers).get("Last-Event-ID"));
      const body = bodies.shift();
      if (body === undefined) return new Response(null, { status: 401 });
      return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(body)); c.close(); } }), { status: 200 });
    }) as typeof fetch;
    const applied: number[] = [];
    const states: ConnectionState[] = [];
    await new Promise<void>(done => {
      liveSource(RUN, { fetcher, retryMs: 1 }).start({
        onEvents: events => applied.push(...events.map(e => e.seq)),
        onState: state => { states.push(state); if (state.kind === "failed") done(); },
      });
    });
    expect(sent).toEqual([null, "2", "3"]);
    expect(applied).toEqual([1, 2, 3]);
    expect(states).toContainEqual({ kind: "reconnecting", fromSeq: 2, attempt: 1 });
    expect(states.at(-1)).toEqual({ kind: "failed", reason: "unauthorized" });
  });
});

describe("live source restarted for the same run", () => {
  it("starts from the last applied seq instead of replaying", async () => {
    const sent: (string | null)[] = [];
    const fetcher = (async (_url: string, init?: RequestInit) => {
      sent.push(new Headers(init?.headers).get("Last-Event-ID"));
      return new Response(null, { status: 401 });
    }) as typeof fetch;
    await new Promise<void>(done => {
      liveSource(RUN, { fetcher, fromSeq: 7 }).start({ onEvents: () => undefined, onState: state => { if (state.kind === "failed") done(); } });
    });
    expect(sent).toEqual(["7"]);
  });
});

describe("docs/09 state matrix", () => {
  it("renders unknown, never zero, for anything not established", () => {
    for (const state of [{ kind: "loading" }, { kind: "signed_out" }, { kind: "failed", reason: "unreachable" }, { kind: "recorded" }] as SnapshotState[]) {
      for (const row of [...buyerRows(state), ...paymentRows(state), ...workerRows(state), ...counterRows(state)]) {
        expect(row.value, row.label).toMatch(/^unknown/);
        expect(row.tone).toBe("unknown");
      }
    }
    expect(counterRows(loaded()).find(r => r.label === "Authorizations created")!.value).toBe("unknown — not reported to the API");
  });

  it("never shows an unresolved payment as success and labels simulation", () => {
    const state = loaded({ order: { orderId: "o", keySuffix: "abcd", inputHash: "h", state: "PAYMENT_UNRESOLVED", currentGeneration: 0, responseHold: "none" },
      payment: { state: "UNRESOLVED", mode: "simulated", simulatedReceiptSuffix: null, confirmedAt: null, errorCode: null } });
    const rows = paymentRows(state);
    expect(rows.find(r => r.label === "Payment state")).toMatchObject({ tone: "attention", value: "Unresolved — outcome not established yet; reconciling" });
    expect(rows.find(r => r.label === "Mode")!.value).toBe("Simulated payment — not a blockchain transaction");
  });

  it("reports F1 only as far as the API observed it: held, released, then lost; never as a payment failure", () => {
    const at = (responseHold: "held" | "released" | "dropped") => loaded({ order: { orderId: "o", keySuffix: "abcd", inputHash: "h", state: "QUEUED", currentGeneration: 0, responseHold },
      payment: { state: "SETTLED", mode: "simulated", simulatedReceiptSuffix: "1d3170", confirmedAt: null, errorCode: null } });
    const action = (state: SnapshotState) => buyerRows(state).find(r => r.label === "Current action")!.value;
    expect(action(at("held"))).toBe("Paid; the API is holding the response at after_admission_commit_before_http_response (not sent yet)");
    expect(action(at("released"))).toBe("Held response released; the API has not recorded the drop yet");
    expect(action(at("dropped"))).toBe("Response lost: the API dropped it after admission committed; the order and payment stand");
    for (const hold of ["held", "released"] as const) expect(action(at(hold))).not.toMatch(/lost|recover|checking/i);
    expect(paymentRows(at("dropped")).find(r => r.label === "Payment state")!.value).toBe("Settled (simulated settlement)");
  });

  it("never claims a 402 that intent creation did not issue", () => {
    const intent = loaded({ order: { orderId: "o", keySuffix: "abcd", inputHash: "h", state: "INTENT_CREATED", currentGeneration: 0, responseHold: "none" } });
    const action = buyerRows(intent).find(r => r.label === "Current action")!.value;
    // Intent creation answers 201 and issues no challenge, so naming a 402 here would be invented state.
    expect(action).toBe("Intent created; awaiting payment");
    expect(action).not.toMatch(/402|requested/i);
  });

  it("gates F1-F4 from committed state with the contract's reasons", () => {
    expect(enabled(loaded())).toEqual({ BUY: true, F1: true, F2: true, F3: true, F4: false });
    // Review round 2, finding 2: the buyer recovers on its own and a pending instruction survives a restart,
    // so an existing order is no longer a dead end — the text has to say which path recovers it.
    const ordered = loaded({ order: { orderId: "o", keySuffix: "abcd", inputHash: "h", state: "QUEUED", currentGeneration: 0, responseHold: "none" } });
    expect(enabled(ordered)["BUY"]).toBe(false);
    expect(reason(ordered, "BUY")).toBe("This run already has its order; the buyer recovers it on its own, and a pending instruction survives a restart. Nothing to instruct.");
    const finished = loaded({ order: { orderId: "o", keySuffix: "abcd", inputHash: "h", state: "SUCCEEDED", currentGeneration: 1, responseHold: "none" },
      result: { state: "PUBLISHED", sha256: "a".repeat(64), publishedAt: "2026-11-06T00:00:00.000Z", available: true } as never });
    expect(enabled(finished)["BUY"]).toBe(false);
    expect(reason(finished, "BUY")).toBe("This run already has its order and its result; nothing left to recover.");
    expect(reason(loaded({ lab: { pending: [{ command: "purchase", checkpoint: null }], dropUsed: false, parkedWorkerBarrier: null } }), "BUY"))
      .toBe("Instructed: waiting for the local buyer (buyer follow) to request the order.");
    expect(reason(loaded(), "F4")).toBe("Needs an exited worker child: arm F3 and let the supervisor record the child's exit first.");
    const exited = loaded({ worker: { latestAttempt: null, process: { kind: "exited", checkpoint: "worker_after_claim", generation: 1, childSequence: 1, exitCode: null, exitSignal: "SIGKILL", observedAt: "t" } } });
    expect(enabled(exited)).toMatchObject({ F3: false, F4: true });
    expect(reason(exited, "F3")).toBe("The worker child has exited; restart it with F4 first.");
    const armed = loaded({ lab: { pending: [{ command: "crash_worker", checkpoint: "worker_after_claim" }, { command: "drop_response", checkpoint: null }], dropUsed: false, parkedWorkerBarrier: null } });
    expect(enabled(armed)).toMatchObject({ F1: false, F3: false });
    expect(reason(loaded({ lab: { pending: [], dropUsed: true, parkedWorkerBarrier: null } }), "F1")).toBe("Already used in this run: one response drop per run.");
    expect(new Set(controlStates(loaded({ lab: null })).map(c => c.reason))).toEqual(new Set(["Lab controls are off in this runtime (LAB_CONTROLS_ENABLED is not set)."]));
    expect(new Set(controlStates({ kind: "recorded" }).map(c => c.enabled))).toEqual(new Set([false]));
    expect(reason(loaded({ run: { ...base.run!, state: "COMPLETED" } }), "F2")).toBe("This run is completed; controls need an active run.");
    expect(controlStates(loaded(), new Set(["F2"])).find(c => c.id === "F2")).toMatchObject({ enabled: false, reason: "Sending to the API…" });
  });
});
