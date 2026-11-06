import type { DisplayEvent } from "@fulfill402/contracts";

/**
 * Timeline data sources (ADR-057). The renderer only sees `TimelineSource`: the live source reads the
 * operator's authenticated SSE stream; the recorded source replays a trace and never touches the API.
 * M6 drives the same renderer from its recorded trace through this seam.
 */
export type ConnectionState =
  | { kind: "connecting" }
  | { kind: "connected"; lastSeq: number }
  | { kind: "reconnecting"; fromSeq: number; attempt: number }
  | { kind: "failed"; reason: "unauthorized" | "not_found" | "gave_up" }
  | { kind: "recorded"; events: number };

export interface TimelineHandlers {
  onEvents(events: DisplayEvent[]): void;
  onState(state: ConnectionState): void;
}

export interface TimelineSource {
  /** Starts delivery; returns a function that stops it. */
  start(handlers: TimelineHandlers): () => void;
}

export interface SseMessage { id?: string; event: string; data: string }

/** Incremental parser for SSE framing: comments ignored, multi-line data joined, CRLF tolerated. */
export function createSseParser(): { push(chunk: string): SseMessage[] } {
  let buffer = "";
  return {
    push(chunk) {
      buffer += chunk.replace(/\r\n?/g, "\n");
      const messages: SseMessage[] = [];
      let end: number;
      while ((end = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const message: SseMessage = { event: "message", data: "" };
        const data: string[] = [];
        for (const line of block.split("\n")) {
          if (line === "" || line.startsWith(":")) continue;
          const colon = line.indexOf(":");
          const field = colon < 0 ? line : line.slice(0, colon);
          const value = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
          if (field === "id") message.id = value;
          else if (field === "event") message.event = value;
          else if (field === "data") data.push(value);
        }
        message.data = data.join("\n");
        if (data.length > 0) messages.push(message);
      }
      return messages;
    },
  };
}

/** Adds only unseen sequence numbers of this run, keeping seq order: a replayed event is never shown twice. */
export function mergeEvents(current: readonly DisplayEvent[], incoming: readonly DisplayEvent[], runId: string): DisplayEvent[] {
  const seen = new Set(current.map(event => event.seq));
  const fresh = incoming.filter(event => event.runId === runId && Number.isSafeInteger(event.seq) && event.seq > 0 && !seen.has(event.seq) && (seen.add(event.seq), true));
  if (fresh.length === 0) return current as DisplayEvent[];
  return [...current, ...fresh].sort((a, b) => a.seq - b.seq);
}

export interface LiveOptions {
  fetcher?: typeof fetch;
  retryMs?: number;
  maxAttempts?: number;
  /** Resume after this seq (the last event the page already applied), so a restarted source never replays. */
  fromSeq?: number;
}

/**
 * The operator stream. A dropped connection reconnects with `Last-Event-ID` set to the last applied
 * seq, so the server resumes strictly after it. 401 and 404 are terminal; anything else is retried
 * with a bounded back-off and then reported as failed, never as connected.
 */
export function liveSource(runId: string, options: LiveOptions = {}): TimelineSource {
  const fetcher = options.fetcher ?? ((input, init) => fetch(input, init));
  const retryMs = options.retryMs ?? 1000;
  const maxAttempts = options.maxAttempts ?? 30;
  return {
    start(handlers) {
      let stopped = false;
      let lastSeq = options.fromSeq ?? 0;
      let attempt = 0;
      let controller: AbortController | undefined;
      const run = async () => {
        handlers.onState({ kind: "connecting" });
        while (!stopped) {
          controller = new AbortController();
          try {
            const headers: Record<string, string> = { accept: "text/event-stream" };
            if (lastSeq > 0) headers["Last-Event-ID"] = String(lastSeq);
            const response = await fetcher(`/api/runs/${encodeURIComponent(runId)}/events`, { headers, cache: "no-store", credentials: "same-origin", signal: controller.signal });
            if (response.status === 401 || response.status === 404) {
              handlers.onState({ kind: "failed", reason: response.status === 401 ? "unauthorized" : "not_found" });
              return;
            }
            if (!response.ok || !response.body) throw new Error("stream_unavailable");
            attempt = 0;
            handlers.onState({ kind: "connected", lastSeq });
            const parser = createSseParser();
            const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
            for (;;) {
              const { value, done } = await reader.read();
              if (done) break;
              const events: DisplayEvent[] = [];
              for (const message of parser.push(value)) {
                if (message.event !== "timeline" || message.id === undefined) continue;
                const event = JSON.parse(message.data) as DisplayEvent;
                if (event.seq > lastSeq && String(event.seq) === message.id) {
                  events.push(event);
                  lastSeq = event.seq;
                }
              }
              if (events.length > 0) {
                handlers.onEvents(events);
                handlers.onState({ kind: "connected", lastSeq });
              }
            }
          } catch {
            // Fall through to a reconnect from the last applied id.
          }
          if (stopped) return;
          attempt += 1;
          if (attempt > maxAttempts) {
            handlers.onState({ kind: "failed", reason: "gave_up" });
            return;
          }
          handlers.onState({ kind: "reconnecting", fromSeq: lastSeq, attempt });
          await new Promise(done => setTimeout(done, retryMs * Math.min(attempt, 5)));
        }
      };
      void run();
      return () => {
        stopped = true;
        controller?.abort();
      };
    },
  };
}

/** A recorded trace: delivered once, read-only, no network beyond loading the trace itself. */
export function recordedSource(load: () => Promise<DisplayEvent[]>): TimelineSource {
  return {
    start(handlers) {
      let stopped = false;
      void load().then(
        events => {
          if (stopped) return;
          handlers.onEvents(events);
          handlers.onState({ kind: "recorded", events: events.length });
        },
        () => { if (!stopped) handlers.onState({ kind: "failed", reason: "not_found" }); },
      );
      return () => { stopped = true; };
    },
  };
}

export function connectionText(state: ConnectionState): string {
  switch (state.kind) {
    case "connecting": return "Connecting to the event stream…";
    case "connected": return state.lastSeq === 0 ? "Connected; no events yet" : `Connected; last event ${state.lastSeq}`;
    case "reconnecting": return `Reconnecting from event ${state.fromSeq} (attempt ${state.attempt})`;
    case "failed": return state.reason === "unauthorized" ? "Stream failed: operator sign-in required"
      : state.reason === "not_found" ? "Stream failed: run not found" : "Stream failed: gave up reconnecting";
    case "recorded": return `Recorded run — read only (${state.events} events)`;
  }
}
