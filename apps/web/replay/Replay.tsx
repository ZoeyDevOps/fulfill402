import { useEffect, useReducer, useRef, useState } from "react";
import type { DisplayEvent } from "@fulfill402/contracts";
import { EventInspector, EventTimeline } from "../src/Timeline.tsx";
import { connectionText, mergeEvents, type ConnectionState } from "../src/stream.ts";
import type { ReplayScenario } from "./manifest.ts";
import {
  INITIAL_PLAYER,
  keyMoments,
  PLAYBACK_INTERVAL_MS,
  playerReducer,
  positionText,
  type PlayerState,
} from "./player.ts";
import {
  failureText,
  loadManifest,
  loadTrace,
  provenanceLabel,
  staticTraceSource,
  type LoadOptions,
  type ManifestResult,
  type TraceResult,
} from "./trace-source.ts";

/**
 * The static replay page: recorded runs only, read only, no connection to a lab. Scenario navigation is
 * the URL hash (#<id>), so it works under any subpath without server rewrites. Data flows manifest,
 * loadTrace, staticTraceSource (the TimelineSource seam), the shared EventTimeline; the player only
 * decides how many delivered events are revealed.
 */
export interface ReplayViewProps {
  manifest: { kind: "loading" } | ManifestResult;
  scenarioId: string | null;
  trace: { kind: "loading" } | TraceResult | null;
  connection: ConnectionState | null;
  events: readonly DisplayEvent[];
  player: PlayerState;
  selected: number | null;
  onPlay(): void;
  onPause(): void;
  onSeek(position: number): void;
  onStep(delta: -1 | 1): void;
  onSelect(seq: number | null): void;
}

const MODE_LABEL = "Recorded run — read only";

function ManifestState({ manifest }: { manifest: ReplayViewProps["manifest"] }) {
  const [state, text] =
    manifest.kind === "loading"
      ? ["loading", "Loading the recorded runs…"]
      : manifest.kind !== "loaded"
        ? [manifest.kind, failureText("The list of recorded runs", manifest)]
        : manifest.manifest.scenarios.length === 0
          ? ["empty", "This replay contains no recorded runs."]
          : ["loaded", `${manifest.manifest.scenarios.length} recorded runs`];
  return (
    <p data-testid="manifest-state" data-state={state}>
      {text}
    </p>
  );
}

function ScenarioNav({ scenarios, current }: { scenarios: readonly ReplayScenario[]; current: string | null }) {
  return (
    <nav aria-label="Recorded scenarios" className="replay-nav">
      <ul>
        {scenarios.map((scenario) => (
          <li key={scenario.id}>
            <a
              data-testid={`scenario-${scenario.id}`}
              href={`#${scenario.id}`}
              aria-current={scenario.id === current ? "page" : undefined}
            >
              {scenario.title}
            </a>{" "}
            <span className="label provenance" data-provenance={scenario.provenance}>
              {provenanceLabel(scenario.provenance)}
            </span>
          </li>
        ))}
      </ul>
    </nav>
  );
}

function traceState(id: string, trace: ReplayViewProps["trace"]): [string, string] {
  if (trace === null) return ["not_found", `No recorded run named ${id.slice(0, 40)} in this replay.`];
  if (trace.kind === "loading") return ["loading", `Loading recorded run ${id}…`];
  if (trace.kind !== "loaded") return [trace.kind, failureText(`Recorded run ${id}`, trace)];
  if (trace.trace.eventCount === 0) return ["empty", `Recorded run ${id} has no events.`];
  return ["loaded", `Recorded run ${id}: ${trace.trace.eventCount} events`];
}

function Player({
  player,
  playable,
  label,
  onPlay,
  onPause,
  onSeek,
  onStep,
}: Pick<ReplayViewProps, "player" | "onPlay" | "onPause" | "onSeek" | "onStep"> & {
  playable: boolean;
  label: string;
}) {
  return (
    <div className="player">
      <button type="button" data-testid="play" disabled={!playable || player.playing} onClick={onPlay}>
        Play
      </button>
      <button type="button" data-testid="pause" disabled={!playable || !player.playing} onClick={onPause}>
        Pause
      </button>
      <button
        type="button"
        data-testid="step-back"
        aria-label="Previous event"
        disabled={!playable || player.position === 0}
        onClick={() => onStep(-1)}
      >
        ‹
      </button>
      <button
        type="button"
        data-testid="step-forward"
        aria-label="Next event"
        disabled={!playable || player.position === player.total}
        onClick={() => onStep(1)}
      >
        ›
      </button>
      <input
        type="range"
        data-testid="scrubber"
        aria-label="Scrub recorded events"
        aria-valuetext={label}
        disabled={!playable}
        min={0}
        max={player.total}
        step={1}
        value={player.position}
        onChange={(event) => onSeek(Number(event.currentTarget.value))}
      />
      <span data-testid="position">{label}</span>
    </div>
  );
}

export function ReplayView(props: ReplayViewProps) {
  const { manifest, scenarioId, trace, connection, events, player, selected, onSelect } = props;
  const scenarios = manifest.kind === "loaded" ? manifest.manifest.scenarios : [];
  const scenario = scenarios.find((item) => item.id === scenarioId);
  const loaded = trace !== null && trace.kind === "loaded" ? trace.trace : null;
  const playable = loaded !== null && events.length > 0;
  const revealed = events.slice(0, player.position);
  const [state, stateText] = scenarioId === null ? ["", ""] : traceState(scenarioId, trace);
  return (
    <main className="replay">
      <header>
        <h1>Fulfill402 replay</h1>
        <span className="label" data-testid="mode-label">
          {MODE_LABEL}
        </span>
      </header>
      <p className="notice">
        A static recording of past lab runs. It has no connection to a lab, an API, a wallet or a blockchain, and
        nothing on this page can change or move anything.
      </p>
      <ManifestState manifest={manifest} />
      {scenarios.length > 0 && <ScenarioNav scenarios={scenarios} current={scenarioId} />}
      {manifest.kind === "loaded" && scenarioId !== null && (
        <section aria-labelledby="replay-run-heading">
          <h2 id="replay-run-heading">{scenario?.title ?? "Recorded run"}</h2>
          {scenario && (
            <p>
              <strong
                data-testid="provenance"
                data-provenance={scenario.provenance}
                className={scenario.provenance === "simulated" ? "label provenance simulated" : "label provenance"}
              >
                {provenanceLabel(scenario.provenance)}
              </strong>{" "}
              {scenario.summary} <span className="muted">Recorded at {scenario.revision}</span>
            </p>
          )}
          <p data-testid="trace-state" data-state={state}>
            {stateText}
          </p>
          <dl className="rows">
            <div>
              <dt>Run</dt>
              <dd>
                <code data-testid="run-id">{loaded ? loaded.runId : "unknown"}</code>
              </dd>
            </div>
            <div>
              <dt>Events in trace</dt>
              <dd>
                <span data-testid="event-total">{loaded ? loaded.eventCount : "unknown"}</span>
              </dd>
            </div>
            <div>
              <dt>Payment mode</dt>
              <dd>{loaded ? loaded.paymentMode : "unknown"}</dd>
            </div>
          </dl>
          <p data-testid="connection" role="status" className="connection">
            {connection ? connectionText(connection) : "Recorded trace not delivered yet"}
          </p>
          <Player {...props} playable={playable} label={loaded ? positionText(player) : stateText} />
          <div role="group" aria-label="Recorded scenario moments" className="moments">
            {keyMoments(events).map((moment) => (
              <button
                type="button"
                key={moment.id}
                data-testid={`moment-${moment.id}`}
                onClick={() => props.onSeek(moment.position)}
              >
                Jump to: {moment.label}
              </button>
            ))}
          </div>
          {loaded && (
            <div className="timeline-layout">
              {player.position > 0 ? (
                <EventTimeline events={revealed} selected={selected} onSelect={onSelect} />
              ) : events.length > 0 ? (
                <p data-testid="at-start" className="muted">
                  Playback is at the start: press Play or drag the scrubber.
                </p>
              ) : null}
              <EventInspector
                event={selected === null ? undefined : revealed.find((event) => event.seq === selected)}
                onClose={() => onSelect(null)}
              />
            </div>
          )}
        </section>
      )}
    </main>
  );
}

/** The hash names the scenario; a malformed escape is kept raw, so it is reported as not found rather than thrown. */
function readHash(): string {
  const raw = window.location.hash.slice(1);
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function ReplayApp({ options }: { options?: LoadOptions }) {
  const optionsRef = useRef(options);
  const [manifest, setManifest] = useState<ReplayViewProps["manifest"]>({ kind: "loading" });
  const [hash, setHash] = useState(readHash);
  const [trace, setTrace] = useState<ReplayViewProps["trace"]>({ kind: "loading" });
  const [connection, setConnection] = useState<ConnectionState | null>(null);
  const [events, setEvents] = useState<DisplayEvent[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [player, dispatch] = useReducer(playerReducer, INITIAL_PLAYER);

  useEffect(() => {
    let current = true;
    void loadManifest(optionsRef.current).then((result) => {
      if (current) setManifest(result);
    });
    return () => {
      current = false;
    };
  }, []);

  useEffect(() => {
    const onHashChange = () => setHash(readHash());
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  const scenarios = manifest.kind === "loaded" ? manifest.manifest.scenarios : null;
  const scenarioId = scenarios === null ? null : hash !== "" ? hash : (scenarios[0]?.id ?? null);
  const scenario = scenarios?.find((item) => item.id === scenarioId);

  useEffect(() => {
    if (scenarioId === null) return;
    setEvents([]);
    setSelected(null);
    setConnection(null);
    if (!scenario) {
      setTrace(null);
      return;
    }
    setTrace({ kind: "loading" });
    let current = true;
    let stop: (() => void) | undefined;
    void loadTrace(scenario, optionsRef.current).then((result) => {
      if (!current) return;
      setTrace(result);
      if (result.kind !== "loaded") return;
      const { runId } = result.trace;
      stop = staticTraceSource(result.trace).start({
        onEvents: (incoming) => setEvents((previous) => mergeEvents(previous, incoming, runId)),
        onState: setConnection,
      });
    });
    return () => {
      current = false;
      stop?.();
    };
  }, [scenarioId, scenario]);

  // Delivered events define the playable length; a new scenario (no events) rewinds to the start.
  useEffect(() => {
    dispatch({ type: "reset", total: events.length });
  }, [events]);

  useEffect(() => {
    if (!player.playing) return;
    const timer = setInterval(() => dispatch({ type: "tick" }), PLAYBACK_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [player.playing]);

  useEffect(() => {
    if (selected !== null && !events.slice(0, player.position).some((event) => event.seq === selected))
      setSelected(null);
  }, [selected, events, player.position]);

  return (
    <ReplayView
      manifest={manifest}
      scenarioId={scenarioId}
      trace={trace}
      connection={connection}
      events={events}
      player={player}
      selected={selected}
      onPlay={() => dispatch({ type: "play" })}
      onPause={() => dispatch({ type: "pause" })}
      onSeek={(position) => dispatch({ type: "seek", position })}
      onStep={(delta) => dispatch({ type: "step", delta })}
      onSelect={setSelected}
    />
  );
}
