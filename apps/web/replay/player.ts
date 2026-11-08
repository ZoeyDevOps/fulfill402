import type { DisplayEvent } from "@fulfill402/contracts";

/**
 * Playback over an already-delivered recorded trace: position is how many events are revealed
 * (0..total). A pure reducer, so play, pause, scrub and step are testable without a browser.
 */
export const PLAYBACK_INTERVAL_MS = 600;

export interface PlayerState {
  total: number;
  position: number;
  playing: boolean;
}

export const INITIAL_PLAYER: PlayerState = { total: 0, position: 0, playing: false };

export type PlayerAction =
  | { type: "reset"; total: number }
  | { type: "play" }
  | { type: "pause" }
  | { type: "tick" }
  | { type: "seek"; position: number }
  | { type: "step"; delta: -1 | 1 };

const clamp = (value: number, total: number) => Math.min(Math.max(value, 0), total);

export function playerReducer(state: PlayerState, action: PlayerAction): PlayerState {
  switch (action.type) {
    case "reset":
      return { total: Number.isFinite(action.total) ? Math.max(0, Math.trunc(action.total)) : 0, position: 0, playing: false };
    case "play":
      if (state.total === 0) return state;
      return state.position >= state.total ? { ...state, position: 0, playing: true } : { ...state, playing: true };
    case "pause":
      return state.playing ? { ...state, playing: false } : state;
    case "tick": {
      if (!state.playing) return state;
      const position = state.position + 1;
      return position >= state.total ? { ...state, position: state.total, playing: false } : { ...state, position };
    }
    case "seek":
      if (!Number.isFinite(action.position)) return state;
      return { ...state, position: clamp(Math.round(action.position), state.total), playing: false };
    case "step":
      return { ...state, position: clamp(state.position + action.delta, state.total), playing: false };
  }
}

export function positionText(state: PlayerState): string {
  return `Showing ${state.position} of ${state.total} events`;
}

export interface Moment {
  id: string;
  label: string;
  position: number;
  seq: number;
}

/** Fault-injection controls whose application is a scenario moment; other controls are plumbing. */
const CONTROL_MOMENTS: Readonly<Record<string, string>> = {
  drop_response: "Response dropped (F1)",
  duplicate_purchase: "Duplicate submission (F2)",
  crash_worker: "Worker kill applied (F3)",
  restart_recover: "Restart applied (F4)",
};

const EVENT_MOMENTS: Readonly<Partial<Record<DisplayEvent["eventType"], [string, string]>>> = {
  "order.admitted": ["paid_admission", "Paid admission"],
  "worker.process_exited": ["worker_exit", "Worker exit observed"],
  "worker.retry_started": ["retry_started", "Retry started"],
  "result.published": ["result_published", "Result published"],
};

function momentOf(event: DisplayEvent): [string, string] | undefined {
  if (event.eventType === "scenario.applied") {
    const control = event.data["control"];
    if (typeof control !== "string" || !Object.hasOwn(CONTROL_MOMENTS, control)) return undefined;
    return [control, CONTROL_MOMENTS[control]!];
  }
  return EVENT_MOMENTS[event.eventType];
}

/** The first event of each moment kind, in playback order; position is the 1-based index revealing it. */
export function keyMoments(events: readonly DisplayEvent[]): Moment[] {
  const moments: Moment[] = [];
  const seen = new Set<string>();
  events.forEach((event, index) => {
    const moment = momentOf(event);
    if (!moment || seen.has(moment[0])) return;
    seen.add(moment[0]);
    moments.push({ id: moment[0], label: moment[1], position: index + 1, seq: event.seq });
  });
  return moments;
}
