import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { CAPABILITY_NOTICE, SIMULATED_PAYMENTS_LABEL, type DisplayEvent } from "@fulfill402/contracts";
import { fetchRecordedTrace, fetchReportPreview, fetchSnapshot, signIn } from "./api.ts";
import { connectionText, liveSource, mergeEvents, recordedSource, type ConnectionState, type LiveOptions, type TimelineSource } from "./stream.ts";
import { EventInspector, EventTimeline } from "./Timeline.tsx";
import { buyerRows, controlStates, counterRows, orderRows, paymentRows, workerRows, type ControlId, type Row, type SnapshotState } from "./view.ts";

function Rows({ rows }: { rows: Row[] }) {
  return (
    <dl className="rows">
      {rows.map(row => (
        <div key={row.label} data-tone={row.tone}>
          <dt>{row.label}</dt>
          <dd>{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Card({ id, title, rows }: { id: string; title: string; rows: Row[] }) {
  return (
    <section className="card" aria-labelledby={`${id}-heading`} data-testid={`${id}-card`}>
      <h3 id={`${id}-heading`}>{title}</h3>
      <Rows rows={rows} />
    </section>
  );
}

function SignIn({ onSignedIn }: { onSignedIn(): void }) {
  const [message, setMessage] = useState("");
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const code = String(new FormData(event.currentTarget).get("code") ?? "");
    const outcome = await signIn(code);
    if (outcome === "ok") onSignedIn();
    else setMessage(outcome === "limited" ? "Too many attempts; wait a minute." : outcome === "unreachable" ? "The API is unreachable." : "That bootstrap code was not accepted.");
  };
  return (
    <section className="card signin" aria-labelledby="signin-heading">
      <h2 id="signin-heading">Operator sign-in</h2>
      <form onSubmit={submit}>
        <label htmlFor="bootstrap-code">Local bootstrap code (from lab:init)</label>
        <input id="bootstrap-code" name="code" type="password" autoComplete="off" required />
        <button type="submit">Sign in</button>
      </form>
      <p role="status" aria-live="polite">{message}</p>
    </section>
  );
}

export function Dashboard({ mode, source }: { mode: "live" | "recorded"; source?: (runId: string, options: LiveOptions) => TimelineSource }) {
  const recorded = mode === "recorded";
  const [snapshot, setSnapshot] = useState<SnapshotState>(recorded ? { kind: "recorded" } : { kind: "loading" });
  const [events, setEvents] = useState<DisplayEvent[]>([]);
  const [connection, setConnection] = useState<ConnectionState>({ kind: "connecting" });
  const [selected, setSelected] = useState<number | null>(null);
  const [busy, setBusy] = useState<ReadonlySet<ControlId>>(new Set());
  const [controlMessage, setControlMessage] = useState("");
  const [preview, setPreview] = useState<string | null>(null);
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const refresh = useCallback(() => {
    if (recorded) return;
    void fetchSnapshot().then(setSnapshot);
  }, [recorded]);
  const scheduleRefresh = useCallback(() => {
    clearTimeout(refreshTimer.current);
    refreshTimer.current = setTimeout(refresh, 100);
  }, [refresh]);

  useEffect(() => {
    if (recorded) return;
    refresh();
    // Committed state is re-read on every event and at a slow interval; nothing is predicted locally.
    const timer = setInterval(refresh, 2000);
    return () => { clearInterval(timer); clearTimeout(refreshTimer.current); };
  }, [recorded, refresh]);

  const runId = snapshot.kind === "loaded" ? snapshot.snapshot.run?.runId ?? null : null;
  // The stream follows the last run a snapshot reported. A failed or signed-out snapshot read does not
  // stop it: the source keeps its cursor and reconnects from it (ADR-057). Only a different run resets it.
  const [followedRun, setFollowedRun] = useState<string | null>(null);
  useEffect(() => { if (runId && runId !== followedRun) setFollowedRun(runId); }, [runId, followedRun]);
  const streamKey = recorded ? "recorded" : followedRun;
  const eventsRef = useRef<DisplayEvent[]>([]);
  eventsRef.current = events;
  const streamRun = useRef<string | null>(null);
  // A terminally failed stream (signed out, gave up) is restarted after a later snapshot loads, from
  // the last applied seq; this is bounded by the snapshot refresh rate.
  const [epoch, setEpoch] = useState(0);
  useEffect(() => {
    if (!recorded && connection.kind === "failed" && snapshot.kind === "loaded") setEpoch(value => value + 1);
  }, [snapshot]);
  useEffect(() => {
    if (!streamKey) return;
    if (streamRun.current !== streamKey) {
      streamRun.current = streamKey;
      eventsRef.current = [];
      setEvents([]);
    }
    const fromSeq = eventsRef.current.at(-1)?.seq ?? 0;
    const timeline = recorded ? recordedSource(fetchRecordedTrace) : (source ?? liveSource)(streamKey, { fromSeq });
    const stop = timeline.start({
      onEvents: incoming => {
        setEvents(current => mergeEvents(current, incoming, recorded ? incoming[0]?.runId ?? "" : streamKey));
        scheduleRefresh();
      },
      onState: setConnection,
    });
    return stop;
  }, [streamKey, recorded, source, scheduleRefresh, epoch]);

  const result = snapshot.kind === "loaded" ? snapshot.snapshot.result : null;
  useEffect(() => {
    if (!result) { setPreview(null); return; }
    void fetchReportPreview(result.orderId).then(setPreview);
  }, [result?.orderId, result?.sha256]);

  const controls = useMemo(() => controlStates(snapshot, busy), [snapshot, busy]);
  const trigger = async (id: ControlId) => {
    if (!runId) return;
    setBusy(current => new Set(current).add(id));
    setControlMessage(`${id}: sending…`);
    try {
      const { sendControl } = await import("./lab-controls.ts");
      const answer = await sendControl(runId, id);
      setControlMessage(answer.accepted ? `${id}: accepted by the API.` : `${id}: refused by the API (${answer.status} ${answer.error}).`);
    } finally {
      setBusy(current => { const next = new Set(current); next.delete(id); return next; });
      refresh();
    }
  };

  const s = snapshot.kind === "loaded" ? snapshot.snapshot : undefined;
  const run = s?.run;
  const paymentLabel = recorded ? "Payment mode: as recorded" : !run ? "Payment mode: unknown" : run.paymentMode === "simulated" ? SIMULATED_PAYMENTS_LABEL : "BASE SEPOLIA TESTNET";
  const inspected = events.find(event => event.seq === selected);

  return (
    <div className="page">
      <header className="top-bar">
        <h1>Fulfill402</h1>
        <span className="label" data-testid="mode-label">{recorded ? "Recorded run — read only" : "Local live lab"}</span>
        <strong className="label simulated">{paymentLabel}</strong>
        <span className="label">Run: <code>{run?.runId ?? (recorded ? events[0]?.runId ?? "unknown" : followedRun ?? "unknown")}</code>{run ? ` (${run.state.toLowerCase()})` : followedRun && !recorded ? " (state unknown)" : ""}</span>
        <span className="label connection" role="status" aria-live="polite" data-testid="connection" data-state={streamKey ? connection.kind : "idle"}>
          {streamKey ? connectionText(connection) : snapshot.kind === "loading" ? "Loading committed state…" : "No event stream: no run to follow"}
        </span>
      </header>
      <main>
        <section aria-labelledby="notice-heading" className="notice">
          <h2 id="notice-heading">What this lab does</h2>
          <p>{CAPABILITY_NOTICE}</p>
          <p className="muted">Simulated payments contact no facilitator, RPC endpoint or blockchain; no simulated value is a transaction.</p>
        </section>
        {snapshot.kind === "signed_out" ? <SignIn onSignedIn={refresh} /> : null}
        {snapshot.kind === "failed" ? <p className="card" role="alert">The API's committed state could not be read ({snapshot.reason === "unreachable" ? "unreachable" : "unexpected response"}). Every value below is unknown.</p> : null}
        <section aria-labelledby="state-heading">
          <h2 id="state-heading">Committed state</h2>
          <div className="cards">
            <Card id="buyer" title="Buyer" rows={buyerRows(snapshot)} />
            <Card id="payment" title="Payment" rows={paymentRows(snapshot)} />
            <Card id="order" title="Order" rows={orderRows(snapshot)} />
            <Card id="worker" title="Worker" rows={workerRows(snapshot)} />
          </div>
        </section>
        <section aria-labelledby="controls-heading" className="controls">
          <h2 id="controls-heading">Scenario controls</h2>
          <p className="muted">The API decides every control and records every refusal; these buttons only reflect its committed state.</p>
          <ul>
            {controls.map(control => (
              <li key={control.id} className="control" data-testid={`control-${control.id}`}>
                <button type="button" disabled={!control.enabled} aria-describedby={`${control.id}-why ${control.id}-explain`} onClick={() => void trigger(control.id)}>
                  {control.title}
                </button>
                <p id={`${control.id}-explain`} className="muted">{control.explanation}</p>
                <p id={`${control.id}-why`} className="reason" data-testid={`reason-${control.id}`}>{control.enabled ? "Available now." : `Disabled: ${control.reason}`}</p>
              </li>
            ))}
          </ul>
          <p role="status" aria-live="polite" data-testid="control-message">{controlMessage}</p>
        </section>
        <section aria-labelledby="timeline-heading" className="timeline-section">
          <h2 id="timeline-heading">Event timeline</h2>
          <div className="timeline-layout">
            <EventTimeline events={events} selected={selected} onSelect={setSelected} />
            <EventInspector event={inspected} onClose={() => setSelected(null)} />
          </div>
        </section>
        <section aria-labelledby="result-heading" className="card result" data-testid="result-pane">
          <h2 id="result-heading">Published result</h2>
          {result ? (
            <>
              <Rows rows={[
                { label: "Status", value: "Published (one canonical result for this order)", tone: "ok" },
                { label: "SHA-256", value: result.sha256, tone: "neutral" },
                { label: "Bytes", value: String(result.byteLength), tone: "neutral" },
                { label: "Published by generation", value: String(result.generation), tone: "neutral" },
                { label: "Published at", value: result.publishedAt, tone: "neutral" },
              ]} />
              <pre className="payload" aria-label="Report preview">{preview ?? "Preview unavailable."}</pre>
              <a href={`/api/orders/${result.orderId}/result`} download={`fulfill402-report-${result.orderId}.json`}>Download the canonical report</a>
            </>
          ) : (
            <Rows rows={[{ label: "Status", tone: s?.order ? (s.order.state === "FAILED" ? "bad" : "progress") : "unknown",
              value: !s ? "unknown" : !s.order ? "no order yet" : s.order.state === "FAILED" ? "No result: execution failed" : "Not published yet" }]} />
          )}
        </section>
        <section aria-labelledby="evidence-heading" className="card" data-testid="evidence-counters">
          <h2 id="evidence-heading">Evidence counters (from committed state)</h2>
          <Rows rows={counterRows(snapshot)} />
        </section>
      </main>
    </div>
  );
}
