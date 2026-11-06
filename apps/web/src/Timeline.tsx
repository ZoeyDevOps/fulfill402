import type { DisplayEvent } from "@fulfill402/contracts";

/**
 * The event renderer (ADR-057). It renders whatever events it is given and knows nothing about where
 * they came from: the live stream today, M6's recorded trace through the same props.
 */
export function EventTimeline({ events, selected, onSelect }: { events: readonly DisplayEvent[]; selected: number | null; onSelect(seq: number | null): void }) {
  if (events.length === 0) return <p className="muted">No committed events received yet.</p>;
  return (
    <ol className="timeline" aria-label="Committed events in sequence order">
      {events.map(event => (
        <li key={event.seq} data-seq={event.seq}>
          <button type="button" className="event-row" aria-pressed={selected === event.seq} aria-controls="event-inspector"
            onClick={() => onSelect(selected === event.seq ? null : event.seq)}>
            <span className="seq">#{event.seq}</span>
            <span className="event-type">{event.eventType}</span>
            <span className="actor">{event.actor}</span>
            <time dateTime={event.timestamp}>{event.timestamp.slice(11, 23)}</time>
          </button>
        </li>
      ))}
    </ol>
  );
}

export function EventInspector({ event, onClose }: { event: DisplayEvent | undefined; onClose(): void }) {
  return (
    <section id="event-inspector" className="inspector" aria-labelledby="inspector-heading">
      <h3 id="inspector-heading">Event inspector</h3>
      {event ? (
        <>
          <dl className="rows">
            <div><dt>Event id (seq)</dt><dd>{event.seq}</dd></div>
            <div><dt>Type</dt><dd>{event.eventType}</dd></div>
            <div><dt>Source</dt><dd>{event.actor}</dd></div>
            <div><dt>Timestamp (UTC)</dt><dd>{event.timestamp}</dd></div>
            <div><dt>Entity</dt><dd>{event.entityType} {event.entityId}</dd></div>
            <div><dt>Correlation</dt><dd>{event.correlationId ?? "none"}</dd></div>
            <div><dt>Payment mode</dt><dd>{event.paymentMode === "simulated" ? "simulated (no blockchain transaction)" : event.paymentMode}</dd></div>
          </dl>
          <h4>Safe payload</h4>
          <pre className="payload" aria-label="Safe payload">{JSON.stringify(event.data, null, 2)}</pre>
          <p className="muted">
            {event.omittedFields > 0 ? `${event.omittedFields} field(s) withheld by the server's display allowlist.` : "No field withheld by the display allowlist."}
          </p>
          <button type="button" onClick={onClose}>Close inspector</button>
        </>
      ) : (
        <p className="muted">Select an event to inspect its id, type, source, time and safe payload.</p>
      )}
    </section>
  );
}
