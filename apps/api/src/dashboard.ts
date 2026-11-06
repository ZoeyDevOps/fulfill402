import type express from "express";
import type { Request, RequestHandler } from "express";
import type pg from "pg";
import { toDisplayEvent } from "@fulfill402/contracts";
import { readDashboard, readEvents } from "@fulfill402/db";
import type { AuthService } from "./auth.ts";

/**
 * M5 operator read surface (ADR-056, ADR-057): the dashboard snapshot and the run's event stream. Both
 * are operator-only (the buyer bearer is refused), mounted behind the purchase router's Host and Origin
 * guard, and read only committed rows. The stream is SSE framing over a plain GET: `id` is the event
 * seq, a reconnect sends `Last-Event-ID` (or `afterSeq`) and resumes strictly after it from the
 * database, so it neither replays nor skips. Nothing is pushed from memory; the database is polled.
 */
/**
 * Open event streams (ADR-057). A stream never ends on its own, so shutdown ends every open stream
 * before awaiting server.close(); a stream requested while closing is refused with 503.
 */
export interface StreamRegistry {
  readonly closing: boolean;
  add(end: () => void): () => void;
  closeAll(): void;
  readonly size: number;
}

export function createStreamRegistry(): StreamRegistry {
  const open = new Set<() => void>();
  let closing = false;
  return {
    get closing() { return closing; },
    get size() { return open.size; },
    add(end) {
      // A stream that registers after shutdown began is ended at once rather than left open.
      if (closing) { end(); return () => undefined; }
      open.add(end);
      return () => { open.delete(end); };
    },
    closeAll() { closing = true; for (const end of [...open]) end(); },
  };
}

export interface DashboardSurface {
  pool: pg.Pool;
  auth: AuthService;
  labEnabled: boolean;
  /** Poll interval of the stream; tests shorten it. */
  pollMs?: number;
  /** Comment line interval that keeps idle connections open through proxies. */
  keepAliveMs?: number;
  /** Shared with the process's shutdown; tests may omit it. */
  streams?: StreamRegistry;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CURSOR = /^(0|[1-9][0-9]{0,15})$/;
const PAGE = 100;

/** Last-Event-ID wins over afterSeq; anything that is not a plain non-negative integer is refused. */
export function resumeCursor(req: Request): number | undefined {
  const header = req.headers["last-event-id"];
  const query = req.query["afterSeq"];
  const raw = typeof header === "string" ? header.trim() : query === undefined ? "0" : typeof query === "string" ? query : undefined;
  if (raw === undefined || !CURSOR.test(raw)) return undefined;
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : undefined;
}

export function mountDashboard(router: express.Router, surface: DashboardSurface): void {
  const { pool, auth } = surface;
  const pollMs = surface.pollMs ?? 250;
  const keepAliveMs = surface.keepAliveMs ?? 15_000;
  const streams = surface.streams ?? createStreamRegistry();
  const refuse: RequestHandler = (_req, res) => { res.status(405).set("Allow", "GET").json({ error: "method_not_allowed" }); };

  router.head("/dashboard", refuse);
  router.get("/dashboard", auth.operator, async (req, res, next) => {
    try {
      const requested = req.query["runId"];
      if (requested !== undefined && (typeof requested !== "string" || !UUID.test(requested))) { res.status(400).json({ error: "invalid_request" }); return; }
      res.json(await readDashboard(pool, requested ?? null, surface.labEnabled));
    } catch (error) {
      next(error);
    }
  });
  router.all("/dashboard", refuse);

  router.head("/runs/:runId/events", refuse);
  router.get("/runs/:runId/events", auth.operator, async (req, res, next) => {
    const runId = req.params["runId"];
    if (typeof runId !== "string" || !UUID.test(runId)) { res.status(404).json({ error: "not_found" }); return; }
    if (streams.closing) { res.status(503).json({ error: "shutting_down" }); return; }
    let cursor = resumeCursor(req);
    if (cursor === undefined) { res.status(400).json({ error: "invalid_request" }); return; }
    // Cleanup is registered before the first await: a client that disconnects while the run is being
    // looked up must still close the stream, or the loop below polls a dead connection for ever.
    let open = true;
    const forget = streams.add(() => { open = false; res.end(); });
    const close = () => { open = false; forget(); };
    res.on("close", close);
    try {
      const exists = await pool.query("SELECT 1 FROM app.demo_runs WHERE id = $1", [runId]);
      if (!exists.rowCount) { close(); res.status(404).json({ error: "not_found" }); return; }
    } catch (error) {
      close();
      next(error);
      return;
    }
    if (!open || res.destroyed) return;
    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();
    res.write("retry: 1000\n\n");
    let idleSince = Date.now();
    while (open) {
      try {
        const page = await readEvents(pool, runId, cursor, PAGE);
        for (const event of page.events) {
          if (!open) break;
          res.write(`id: ${event.seq}\nevent: timeline\ndata: ${JSON.stringify(toDisplayEvent(event))}\n\n`);
          cursor = event.seq;
        }
        if (page.events.length > 0) idleSince = Date.now();
        else if (Date.now() - idleSince >= keepAliveMs) { res.write(": keep-alive\n\n"); idleSince = Date.now(); }
        if (page.events.length === PAGE) continue;
      } catch {
        // The client reconnects from the last id it applied; nothing after it was written.
        res.end();
        return;
      }
      await new Promise(done => setTimeout(done, pollMs));
    }
    res.end();
  });
  router.all("/runs/:runId/events", refuse);
}
