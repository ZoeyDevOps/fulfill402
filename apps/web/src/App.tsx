import { useCallback, useEffect, useState } from "react";
import { M1_CAPABILITY_NOTICE, MILESTONE, SIMULATED_PAYMENTS_LABEL } from "@fulfill402/contracts";
import { fetchHealth, type HealthState } from "./health.ts";

const UNKNOWN = "unknown";

interface Row {
  label: string;
  value: string;
}

/** Status rows derived only from the health response; anything not reported reads "unknown". */
export function statusRows(state: HealthState): Row[] {
  if (state.kind !== "loaded") {
    const api = state.kind === "loading" ? "checking" : state.reason === "unreachable" ? "unreachable" : "unexpected response";
    return [
      { label: "API", value: api },
      { label: "Database", value: UNKNOWN },
      { label: "Schema", value: UNKNOWN },
      { label: "Queue schema", value: UNKNOWN },
      { label: "Payment mode", value: UNKNOWN },
    ];
  }
  const { health } = state;
  return [
    { label: "API", value: health.status },
    { label: "Database", value: health.database },
    {
      label: "Schema",
      value: health.schema.version === null ? UNKNOWN : `version ${health.schema.version}, ${health.schema.compatible ? "compatible" : "incompatible"}`,
    },
    { label: "Queue schema", value: health.schema.queue },
    { label: "Payment mode", value: health.paymentMode },
    { label: "Checked at", value: health.checkedAt },
  ];
}

export function StatusView({ state, onRefresh }: { state: HealthState; onRefresh?: () => void }) {
  return (
    <div className="page">
      <header className="top-bar">
        <h1>Fulfill402</h1>
        <span className="label">Local lab</span>
        <strong className="label simulated" aria-label="Payment mode: simulated payments">
          {SIMULATED_PAYMENTS_LABEL}
        </strong>
      </header>
      <main>
        <section aria-labelledby="notice-heading" className="notice">
          <h2 id="notice-heading">Milestone {MILESTONE} foundation</h2>
          <p>{M1_CAPABILITY_NOTICE}</p>
          <p>
            Payments in this lab are simulated. Nothing here contacts a facilitator, an RPC endpoint or a blockchain, and no
            simulated value is a transaction.
          </p>
        </section>
        <section aria-labelledby="status-heading">
          <h2 id="status-heading">Service status</h2>
          <dl className="status" aria-live="polite">
            {statusRows(state).map(row => (
              <div key={row.label}>
                <dt>{row.label}</dt>
                <dd>{row.value}</dd>
              </div>
            ))}
          </dl>
          {onRefresh ? (
            <button type="button" onClick={onRefresh}>
              Check again
            </button>
          ) : null}
        </section>
      </main>
    </div>
  );
}

export function App() {
  const [state, setState] = useState<HealthState>({ kind: "loading" });
  const refresh = useCallback(() => {
    setState({ kind: "loading" });
    void fetchHealth().then(setState);
  }, []);
  useEffect(refresh, [refresh]);
  return <StatusView state={state} onRefresh={refresh} />;
}
