import express, { type Request, type RequestHandler, type Response } from "express";
import type pg from "pg";
import { CHECKPOINT_NAMES, LIMITS, type CheckpointName, type LabControlSettings } from "@fulfill402/contracts";
import { armControl, awaitRelease, consumeControl, reachBarrier, releaseBarrier, withRunTransaction, type ControlOutcome, type LabControl } from "@fulfill402/db";
import type { Logger } from "@fulfill402/runtime";
import type { AuthService } from "./auth.ts";

/**
 * M4 lab control routes (ADR-052). Mounted only when LAB_CONTROLS_ENABLED is set; absent otherwise
 * (404, like any unknown /api path) and never part of the web bundle or a replay. Every route is
 * loopback-only by peer address, Host- and Origin-checked, JSON-only with the API body limit, and
 * authenticated as the operator: every mutation needs the operator session and the local Origin; the
 * buyer bearer credential is refused on every lab route.
 * Requests name a run and a fixed control; none carries a command, PID, path or URL.
 */
export interface LabSurface {
  pool: pg.Pool;
  auth: AuthService;
  settings: LabControlSettings;
  logger: Logger;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const WORKER_CHECKPOINTS: readonly CheckpointName[] = ["worker_after_claim", "worker_before_result_commit"];

/** The peer address of the TCP connection itself; X-Forwarded-For and similar headers are never read. */
export function isLoopbackPeer(address: string | undefined): boolean {
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

const loopbackOnly: RequestHandler = (req, res, next) => {
  if (!isLoopbackPeer(req.socket.remoteAddress)) {
    res.status(403).json({ error: "lab_controls_local_only" });
    return;
  }
  next();
};

/** Bodies are fixed shapes: an empty object, or `{ checkpoint }` from the worker checkpoints for crash-worker. */
function body(req: Request, allowCheckpoint: boolean): { checkpoint?: CheckpointName } | undefined {
  const value = req.body as unknown;
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const keys = Object.keys(value);
  if (keys.length === 0) return {};
  if (!allowCheckpoint || keys.length !== 1 || keys[0] !== "checkpoint") return undefined;
  const checkpoint = (value as { checkpoint: unknown }).checkpoint;
  return WORKER_CHECKPOINTS.find(name => name === checkpoint) ? { checkpoint: checkpoint as CheckpointName } : undefined;
}

function runId(req: Request): string | undefined {
  const id = req.params["runId"];
  return typeof id === "string" && UUID.test(id) ? id : undefined;
}

function answer(res: Response, outcome: ControlOutcome): void {
  if (outcome.accepted) res.status(202).json({ accepted: true, ...(outcome.commandId ? { commandId: outcome.commandId } : {}) });
  else res.status(409).json({ error: outcome.reason });
}

export function createLabRouter(surface: LabSurface): express.Router {
  const router = express.Router();
  const { pool, auth } = surface;
  const json = express.json({ limit: LIMITS.requestBodyBytes, strict: true, type: "application/json" });
  router.use(loopbackOnly, auth.hostGuard);

  const guarded = (work: (req: Request, res: Response) => Promise<void>): RequestHandler => async (req, res, next) => {
    try {
      if (!runId(req)) { res.status(404).json({ error: "run_not_found" }); return; }
      await work(req, res);
    } catch (error) {
      // An unknown run surfaces from the run lock; anything else is an internal error.
      if ((error as { code?: string })?.code === "run_not_found") { res.status(404).json({ error: "run_not_found" }); return; }
      next(error);
    }
  };

  const arm = (control: LabControl, allowCheckpoint: boolean, fixed: CheckpointName | null) =>
    guarded(async (req, res) => {
      const parsed = body(req, allowCheckpoint);
      if (!parsed) { res.status(400).json({ error: "invalid_request" }); return; }
      answer(res, await armControl(pool, runId(req)!, control, parsed.checkpoint ?? fixed));
    });
  const operator = [auth.operator, auth.jsonMutation, json];
  // M5 (ADR-061): instruct the local buyer to make the run's one purchase. The buyer reads the
  // instruction through its own read-only route; the API applies it when the buyer's order arrives.
  router.post("/runs/:runId/commands/purchase", ...operator, arm("purchase", false, null));
  router.post("/runs/:runId/scenarios/drop-response", ...operator, arm("drop_response", false, "after_admission_commit_before_http_response"));
  router.post("/runs/:runId/scenarios/duplicate-purchase", ...operator, arm("duplicate_purchase", false, null));
  router.post("/runs/:runId/scenarios/crash-worker", ...operator, arm("crash_worker", true, "worker_after_claim"));
  router.post("/runs/:runId/scenarios/restart-recover", ...operator, arm("restart_recover", false, null));
  router.post("/runs/:runId/checkpoints/:name/release", ...operator, guarded(async (req, res) => {
    const name = CHECKPOINT_NAMES.find(candidate => candidate === req.params["name"]);
    if (!name || !body(req, false)) { res.status(400).json({ error: "invalid_request" }); return; }
    const outcome = await releaseBarrier(pool, runId(req)!, name, "operator");
    if (outcome.released) res.status(200).json({ released: true });
    else res.status(409).json({ error: outcome.reason });
  }));
  // Read-only control state for a headless runner: barriers, commands and recorded process exits.
  router.get("/runs/:runId/controls", auth.operator, guarded(async (req, res) => {
    const id = runId(req)!;
    const [checkpoints, commands, exits] = await Promise.all([
      pool.query(`SELECT actor, name, generation, reached_at AS "reachedAt", released_at AS "releasedAt" FROM app.lab_checkpoints WHERE run_id = $1 ORDER BY reached_at, id`, [id]),
      pool.query(`SELECT command, checkpoint, state, issued_at AS "issuedAt", applied_at AS "appliedAt" FROM app.lab_commands WHERE run_id = $1 ORDER BY issued_at, id`, [id]),
      pool.query(`SELECT safe_payload AS data, occurred_at AS "occurredAt" FROM app.events WHERE run_id = $1 AND event_type = 'worker.process_exited' ORDER BY seq`, [id]),
    ]);
    res.json({ checkpoints: checkpoints.rows, commands: commands.rows, processExits: exits.rows });
  }));
  // F2: the operator consumes the armed duplicate submission once (a second consume is refused and
  // recorded), then instructs the local buyer to send its one journaled authorization twice.
  router.post("/runs/:runId/commands/duplicate-purchase/consume", ...operator, guarded(async (req, res) => {
    if (!body(req, false)) { res.status(400).json({ error: "invalid_request" }); return; }
    answer(res, await consumeControl(pool, runId(req)!, "duplicate_purchase", "operator", { copies: 2 }));
  }));
  router.all("/{*path}", (_req, res) => { res.status(404).json({ error: "not_found" }); });
  return router;
}

/**
 * F1: called after a paid purchase returned with its admission committed, before any byte of the
 * response is written. When drop_response is armed for the run, the request parks at the
 * persisted after_admission_commit_before_http_response barrier until its one release (or the
 * barrier timeout), then the connection is destroyed without a response. Returns true when dropped.
 */
export async function dropAfterAdmission(surface: LabSurface, req: Request, at: { runId: string; orderId: string }): Promise<boolean> {
  const name: CheckpointName = "after_admission_commit_before_http_response";
  const barrier = await reachBarrier(surface.pool, { runId: at.runId, actor: "api", name, generation: 0, control: "drop_response", orderId: at.orderId });
  if (!barrier) return false;
  const released = await awaitRelease(surface.pool, at.runId, barrier, name, surface.settings.barrierTimeoutMs);
  req.socket.destroy();
  surface.logger.warn({ event: "lab_response_dropped", released }, "lab control dropped the HTTP response after committed admission");
  // M5 (ADR-062): record the drop the API just carried out, so the dashboard reports a lost response
  // only after it happened. A failed write leaves the response shown as held or released, never lost.
  try {
    await withRunTransaction(surface.pool, at.runId, tx => tx.appendEvent({ eventType: "scenario.applied", entityType: "scenario", entityId: barrier,
      correlationId: at.orderId, actor: "api", data: { control: "drop_response", checkpoint: name, outcome: "response_dropped" } }));
  } catch {
    surface.logger.warn({ event: "lab_response_drop_unrecorded" }, "the dropped response could not be recorded");
  }
  return true;
}
