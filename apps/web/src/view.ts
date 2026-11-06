import type { DashboardSnapshot } from "@fulfill402/contracts";

/**
 * The docs/09 state matrix as pure functions (ADR-058). Every value is text; tone only adds a colour
 * and never carries meaning alone. A value the snapshot does not establish reads "unknown", never 0.
 */
export type Tone = "ok" | "progress" | "attention" | "bad" | "unknown" | "neutral";
export interface Row { label: string; value: string; tone: Tone }
export type SnapshotState =
  | { kind: "loading" }
  | { kind: "signed_out" }
  | { kind: "failed"; reason: "unreachable" | "unexpected_response" }
  | { kind: "recorded" }
  | { kind: "loaded"; snapshot: DashboardSnapshot };

export const UNKNOWN = "unknown";
const unknownRow = (label: string): Row => ({ label, value: UNKNOWN, tone: "unknown" });
const loaded = (state: SnapshotState) => (state.kind === "loaded" ? state.snapshot : undefined);

export function buyerRows(state: SnapshotState): Row[] {
  const s = loaded(state);
  if (!s) return [unknownRow("Intent key"), unknownRow("Current action"), unknownRow("Authorizations created (buyer journal)"), unknownRow("Authorizations bound by the API")];
  const { order, payment, result, counters } = s;
  let action: Row;
  if (!s.run) action = { label: "Current action", value: "No run yet", tone: "neutral" };
  else if (!order) action = { label: "Current action", value: "No purchase intent yet", tone: "neutral" };
  // F1 is reported only as far as the API observed it (ADR-062): held, released, then dropped.
  else if (order.responseHold === "held" && !result) action = { label: "Current action", value: "Paid; the API is holding the response at after_admission_commit_before_http_response (not sent yet)", tone: "attention" };
  else if (order.responseHold === "released" && !result) action = { label: "Current action", value: "Held response released; the API has not recorded the drop yet", tone: "attention" };
  else if (order.responseHold === "dropped" && !result) action = { label: "Current action", value: "Response lost: the API dropped it after admission committed; the order and payment stand", tone: "attention" };
  // Intent creation answers 201 and issues no challenge, so this is not a 402 yet (ADR-065).
  else if (!payment) action = { label: "Current action", value: "Intent created; awaiting payment", tone: "progress" };
  else if (payment.state === "UNRESOLVED") action = { label: "Current action", value: "Payment outcome not established; reading the same order, no new authorization", tone: "attention" };
  else if (payment.state === "REJECTED") action = { label: "Current action", value: "Payment rejected; the buyer stops", tone: "bad" };
  else if (payment.state !== "SETTLED") action = { label: "Current action", value: "Authorization submitted; waiting for settlement", tone: "progress" };
  else if (result) action = { label: "Current action", value: order.responseHold === "dropped" ? "Response was lost; the existing order's result is available" : "Result available to download", tone: "ok" };
  else action = { label: "Current action", value: "Paid; waiting for the report", tone: "progress" };
  return [
    { label: "Intent key", value: order ? `…${order.keySuffix}` : "no intent yet", tone: order ? "neutral" : "unknown" },
    action,
    { label: "Authorizations created (buyer journal)", value: "unknown — the buyer's journal is not reported to the API", tone: "unknown" },
    counters ? { label: "Authorizations bound by the API", value: String(counters.authorizationsBound), tone: "neutral" } : unknownRow("Authorizations bound by the API"),
  ];
}

export function paymentRows(state: SnapshotState): Row[] {
  const s = loaded(state);
  if (!s || !s.run) return [unknownRow("Mode"), unknownRow("Quoted amount"), unknownRow("Payment state"), unknownRow("Receipt")];
  const simulated = s.run.paymentMode === "simulated";
  const mode: Row = { label: "Mode", value: simulated ? "Simulated payment — not a blockchain transaction" : "Base Sepolia testnet", tone: "neutral" };
  const amount: Row = s.quote ? { label: "Quoted amount", value: `${s.quote.amountAtomic} atomic units (${s.quote.network})`, tone: "neutral" }
    : { label: "Quoted amount", value: s.order ? "not quoted yet" : UNKNOWN, tone: "unknown" };
  const p = s.payment;
  let paymentState: Row;
  if (!p) paymentState = { label: "Payment state", value: s.order ? "Not submitted" : UNKNOWN, tone: s.order ? "neutral" : "unknown" };
  else if (p.state === "SETTLED") paymentState = { label: "Payment state", value: simulated ? "Settled (simulated settlement)" : "Confirmed on Base Sepolia", tone: "ok" };
  else if (p.state === "UNRESOLVED") paymentState = { label: "Payment state", value: "Unresolved — outcome not established yet; reconciling", tone: "attention" };
  else if (p.state === "REJECTED") paymentState = { label: "Payment state", value: `Rejected${p.errorCode ? ` (${p.errorCode})` : ""}`, tone: "bad" };
  else paymentState = { label: "Payment state", value: "Submitted; awaiting settlement", tone: "progress" };
  const receipt: Row = p?.simulatedReceiptSuffix
    ? { label: "Receipt", value: `sim_…${p.simulatedReceiptSuffix} — simulated receipt ID, not a transaction hash`, tone: "neutral" }
    : { label: "Receipt", value: "none recorded", tone: "neutral" };
  return [mode, amount, paymentState, receipt];
}

const ORDER_STATES: Record<string, [string, Tone]> = {
  AWAITING_PAYMENT: ["Awaiting payment", "progress"],
  PAYMENT_PENDING: ["Payment submitted; not admitted yet", "progress"],
  PAYMENT_UNRESOLVED: ["Payment unresolved; not admitted", "attention"],
  PAYMENT_REJECTED: ["Payment rejected; not admitted", "bad"],
  EXPIRED: ["Quote expired; not admitted", "bad"],
  QUEUED: ["Admitted; queued for a worker", "progress"],
  RUNNING: ["Admitted; a worker attempt is running", "progress"],
  RETRYING: ["Admitted; retrying after a lost attempt", "attention"],
  COMPLETED: ["Completed; result published", "ok"],
  FAILED: ["Failed; attempts exhausted, payment stays settled", "bad"],
};

export function orderRows(state: SnapshotState): Row[] {
  const s = loaded(state);
  if (!s || !s.order) {
    const none = s?.run ? "no order yet" : UNKNOWN;
    return [{ label: "Order ID", value: none, tone: "unknown" }, { label: "Input hash", value: none, tone: "unknown" }, { label: "Admission and execution", value: none, tone: "unknown" }];
  }
  const [text, tone] = ORDER_STATES[s.order.state] ?? [s.order.state, "neutral" as Tone];
  return [
    { label: "Order ID", value: s.order.orderId, tone: "neutral" },
    { label: "Input hash", value: s.order.inputHash, tone: "neutral" },
    { label: "Admission and execution", value: text, tone },
    { label: "Current generation", value: String(s.order.currentGeneration), tone: "neutral" },
  ];
}

export function workerRows(state: SnapshotState): Row[] {
  const s = loaded(state);
  if (!s) return [unknownRow("Worker child"), unknownRow("Latest attempt"), unknownRow("Attempts")];
  const p = s.worker.process;
  let child: Row;
  switch (p.kind) {
    case "none": child = { label: "Worker child", value: "unknown — no supervisor observation in this run", tone: "unknown" }; break;
    case "parked": child = { label: "Worker child", value: `Parked at ${p.checkpoint} (generation ${p.generation}); no exit recorded`, tone: "attention" }; break;
    case "kill_claimed": child = { label: "Worker child", value: `Kill claimed at ${p.checkpoint}; waiting for the observed exit`, tone: "attention" }; break;
    case "exited": child = { label: "Worker child", value: `Exited: child #${p.childSequence ?? UNKNOWN}, ${p.exitSignal ? `signal ${p.exitSignal}` : `exit code ${p.exitCode ?? UNKNOWN}`}, at ${p.checkpoint} (generation ${p.generation}), observed ${p.observedAt}`, tone: "bad" }; break;
    case "restarted": child = { label: "Worker child", value: `New child #${p.childSequence ?? UNKNOWN} started by the restart control; no exit recorded since`, tone: "progress" }; break;
    case "released": child = { label: "Worker child", value: `Released from ${p.checkpoint} (${p.releasedBy}); no exit recorded`, tone: "progress" }; break;
  }
  const a = s.worker.latestAttempt;
  return [
    child,
    a ? { label: "Latest attempt", value: `generation ${a.generation}: ${a.state}${a.checkpoint ? ` at ${a.checkpoint}` : ""}`, tone: a.state === "SUCCEEDED" ? "ok" : a.state === "ABANDONED" || a.state === "FAILED" ? "bad" : "progress" }
      : { label: "Latest attempt", value: s.order ? "none claimed yet" : UNKNOWN, tone: "unknown" },
    s.counters ? { label: "Attempts", value: String(s.counters.attempts), tone: "neutral" } : unknownRow("Attempts"),
  ];
}

export function counterRows(state: SnapshotState): Row[] {
  const c = loaded(state)?.counters;
  const row = (label: string, value: number | null | undefined, why = UNKNOWN): Row =>
    typeof value === "number" ? { label, value: String(value), tone: "neutral" } : { label, value: why, tone: "unknown" };
  return [
    row("Logical orders", c?.logicalOrders),
    row("Authorizations created", null, "unknown — not reported to the API"),
    row("Authorizations bound", c?.authorizationsBound),
    row("Credited settlements", c?.creditedSettlements),
    row("Worker attempts", c?.attempts),
    row("Published results", c?.publishedResults),
  ];
}

export type ControlId = "BUY" | "F1" | "F2" | "F3" | "F4";
export interface ControlState { id: ControlId; title: string; explanation: string; enabled: boolean; reason: string }

export const CONTROLS: { id: ControlId; title: string; explanation: string }[] = [
  { id: "BUY", title: "Start the sample purchase", explanation: "Instructs the local buyer (buyer follow) to make this run's one simulated purchase; the dashboard never holds the buyer credential." },
  { id: "F1", title: "F1 — Drop the response", explanation: "Arms after_admission_commit_before_http_response: the next paid purchase is admitted, then its HTTP response is dropped." },
  { id: "F2", title: "F2 — Duplicate purchase", explanation: "Arms one duplicate submission: the buyer may send its one journaled authorization twice." },
  { id: "F3", title: "F3 — Kill the worker", explanation: "Arms worker_after_claim: the supervisor kills its worker child once the child parks there." },
  { id: "F4", title: "F4 — Restart and recover", explanation: "The supervisor starts a new worker child; the durable queue retries the lost job." },
];

/** Client gating is a courtesy: the server decides every control and records every refusal. */
export function controlStates(state: SnapshotState, busy: ReadonlySet<ControlId> = new Set()): ControlState[] {
  const s = loaded(state);
  const blocked = (reason: string) => CONTROLS.map(c => ({ ...c, enabled: false, reason }));
  if (state.kind === "recorded") return blocked("Recorded run — read only. Controls cannot affect live infrastructure.");
  if (state.kind === "signed_out") return blocked("Sign in as the local operator first.");
  if (!s) return blocked("Waiting for the API's committed state.");
  if (!s.lab) return blocked("Lab controls are off in this runtime (LAB_CONTROLS_ENABLED is not set).");
  if (!s.run) return blocked("Start a run first: no run exists.");
  if (s.run.state !== "ACTIVE") return blocked(`This run is ${s.run.state.toLowerCase()}; controls need an active run.`);
  const pending = (command: string) => s.lab!.pending.some(p => p.command === command);
  const p = s.worker.process;
  const reasons: Record<ControlId, string | null> = {
    BUY: pending("purchase") ? "Instructed: waiting for the local buyer (buyer follow) to request the order."
      : s.order && s.result ? "This run already has its order and its result; nothing left to recover."
      : s.order ? "This run already has its order; the buyer recovers it on its own, and a pending instruction survives a restart. Nothing to instruct." : null,
    F1: pending("drop_response") ? "Armed: the next paid purchase's response will be dropped after admission commits."
      : s.lab.dropUsed ? "Already used in this run: one response drop per run." : null,
    F2: pending("duplicate_purchase") ? "Armed: the local buyer will send its one journaled authorization twice at the same time; both requests carry the same authorization." : null,
    F3: pending("crash_worker") ? "Armed: waiting for a worker child to park at worker_after_claim."
      : s.lab.parkedWorkerBarrier ? `A worker child is parked at ${s.lab.parkedWorkerBarrier.name}; wait for its release or kill.`
      : p.kind === "exited" || p.kind === "kill_claimed" ? "The worker child has exited; restart it with F4 first." : null,
    F4: pending("restart_recover") ? "Restart requested; waiting for the supervisor."
      : p.kind !== "exited" ? "Needs an exited worker child: arm F3 and let the supervisor record the child's exit first." : null,
  };
  return CONTROLS.map(c => {
    const reason = busy.has(c.id) ? "Sending to the API…" : reasons[c.id];
    return { ...c, enabled: reason === null, reason: reason ?? "Available now." };
  });
}
