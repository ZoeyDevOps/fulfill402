import express, { type RequestHandler } from "express";
import { DATASET_SHA256, LIMITS, orderInputSchema, SafeError } from "@fulfill402/contracts";
import { applyPurchaseInstruction, createRun, pendingBuyerInstruction } from "@fulfill402/db";
import { SESSION_COOKIE, type AuthService, type Principal } from "./auth.ts";
import type { Logger } from "@fulfill402/runtime";
import { mountDashboard, type StreamRegistry } from "./dashboard.ts";
import { mountExport } from "./export.ts";
import { dropAfterAdmission, type LabSurface } from "./lab.ts";
import { PurchaseService, type PurchaseOptions, type PurchaseResponse } from "./purchase.ts";

export interface PurchaseSurface extends PurchaseOptions {
  auth: AuthService;
  /** Present only when LAB_CONTROLS_ENABLED is set (M4, ADR-052). */
  lab?: LabSurface;
  /** Stream timing overrides for tests. */
  dashboard?: { pollMs?: number; keepAliveMs?: number; streams?: StreamRegistry };
  /** The app's logger; createApp supplies it. */
  logger?: Logger;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function handle(work: RequestHandler): RequestHandler {
  return async (req, res, next) => {
    try { await work(req, res, next); }
    catch (error) {
      if (!(error instanceof SafeError)) { next(error); return; }
      const status = ({ not_found: 404, run_not_found: 404, unauthorized: 401, active_run_exists: 409,
        idempotency_conflict: 409, authorization_bound_elsewhere: 409, execution_failed: 409, quote_expired: 410,
        invalid_request: 400, payment_policy_rejected: 400, unsupported_profile: 400 } as Record<string, number>)[error.code];
      if (!status) { next(error); return; }
      res.status(status).json({ error: error.code });
    }
  };
}

function respond(res: express.Response, result: PurchaseResponse): void {
  for (const [name, value] of Object.entries(result.headers)) res.setHeader(name, value);
  res.status(result.status).json(result.body);
}

/** Only the bounded M2 purchase and local-auth routes are mounted. */
export function createPurchaseRouter(options: PurchaseSurface): express.Router {
  const router = express.Router();
  const service = new PurchaseService(options);
  const auth = options.auth;
  const json = express.json({ limit: LIMITS.requestBodyBytes, strict: true, type: "application/json" });
  // HEAD is refused explicitly on read routes too: Express would otherwise run the GET handler for it.
  const noMethod = (allow: "GET" | "POST"): RequestHandler => (_req, res) => {
    res.status(405).set("Allow", allow).json({ error: "method_not_allowed" });
  };
  router.use(auth.hostGuard);

  router.post("/session", auth.jsonMutation, json, handle(async (req, res) => {
    const session = await auth.bootstrap(req);
    if (session === "limited") { res.status(429).set("Retry-After", "60").json({ error: "unauthorized" }); return; }
    if (session === "invalid") { res.status(401).json({ error: "unauthorized" }); return; }
    res.setHeader("Set-Cookie", `${SESSION_COOKIE}=${session.token}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=${session.maxAgeSeconds}${auth.secureCookie ? "; Secure" : ""}`);
    res.status(201).json({ role: "operator" });
  }));
  router.delete("/session", auth.operator, handle(async (req, res) => {
    if (req.headers.origin !== options.publicOrigin) { res.status(403).json({ error: "unauthorized" }); return; }
    await auth.revoke(req);
    res.setHeader("Set-Cookie", `${SESSION_COOKIE}=; Path=/api; HttpOnly; SameSite=Strict; Max-Age=0${auth.secureCookie ? "; Secure" : ""}`);
    res.status(204).end();
  }));

  router.post("/runs", auth.operator, auth.jsonMutation, json, handle(async (req, res) => {
    const body = req.body as unknown;
    if (typeof body !== "object" || body === null || Array.isArray(body) || Object.keys(body).sort().join(",") !== "fixtureHash,paymentMode"
        || !("paymentMode" in body) || body.paymentMode !== "simulated" || !("fixtureHash" in body) || body.fixtureHash !== DATASET_SHA256) {
      throw new SafeError("invalid_request", "the fixed simulated run input is required");
    }
    try {
      const run = await createRun(options.pool, { paymentMode: "simulated", fixtureHash: DATASET_SHA256 });
      res.status(201).json(run);
    } catch (error) {
      if (!(error instanceof SafeError) || error.code !== "active_run_exists") throw error;
      // Only the operator sees this: the id lets lab:run report the run a purchase must use.
      const { rows } = await options.pool.query<{ id: string }>("SELECT id FROM app.demo_runs WHERE state = 'ACTIVE'");
      res.status(409).json({ error: "active_run_exists", ...(rows[0] ? { runId: rows[0].id } : {}) });
    }
  }));
  // M5 operator reads: the dashboard snapshot and the run's event stream (operator session only).
  mountDashboard(router, { pool: options.pool, auth, labEnabled: options.lab !== undefined, ...options.dashboard });
  // M6 (ADR-066): the operator's sanitized trace export; any other caller sees an unknown run.
  mountExport(router, { pool: options.pool, auth, ...(options.logger ? { logger: options.logger } : {}) });
  // M5 (ADR-061): the local buyer's read-only view of a pending purchase instruction (lab only).
  if (options.lab) {
    router.head("/runs/:runId/buyer-instruction", noMethod("GET"));
    router.get("/runs/:runId/buyer-instruction", auth.buyer, handle(async (req, res) => {
      const runId = req.params["runId"];
      if (typeof runId !== "string" || !UUID.test(runId)) throw new SafeError("not_found", "the run does not exist");
      const instruction = await pendingBuyerInstruction(options.pool, runId);
      res.json({ purchase: instruction });
    }));
  }
  router.head("/runs/:runId", noMethod("GET"));
  router.get("/runs/:runId", auth.either, handle(async (req, res) => {
    const runId = req.params["runId"];
    if (typeof runId !== "string" || !UUID.test(runId)) throw new SafeError("not_found", "the run does not exist");
    const { rows } = await options.pool.query("SELECT id AS \"runId\", payment_mode AS \"paymentMode\", state, fixture_hash AS \"fixtureHash\" FROM app.demo_runs WHERE id=$1", [runId]);
    if (!rows[0]) throw new SafeError("not_found", "the run does not exist");
    res.json(rows[0]);
  }));

  router.post("/orders", auth.buyer, auth.jsonMutation, json, handle(async (req, res) => {
    const parsed = orderInputSchema.safeParse(req.body);
    if (!parsed.success) throw new SafeError("invalid_request", "the fixed order input is required");
    const key = req.headers["idempotency-key"];
    if (typeof key !== "string") throw new SafeError("invalid_request", "an idempotency key is required");
    const result = await service.create(parsed.data, key);
    // The instruction stays PENDING here on purpose: the buyer may not reach the payment, and a consumed
    // instruction would then be unrecoverable while re-arming is refused as order_exists (ADR-065).
    res.status(result.status).json(result.body);
  }));
  router.post("/orders/:id/purchase", auth.buyer, auth.jsonMutation, json, handle(async (req, res) => {
    const parsed = orderInputSchema.safeParse(req.body);
    if (!parsed.success) throw new SafeError("invalid_request", "the original order input is required");
    const id = req.params["id"];
    const header = req.headers["payment-signature"];
    if (typeof id !== "string" || (header !== undefined && typeof header !== "string")) throw new SafeError("invalid_request", "the paid request is malformed");
    const result = await service.purchase(id, parsed.data, header);
    // A terminal purchase consumes the instruction the buyer named; a pending or unresolved one keeps it,
    // so the follower retries (or resumes after a restart) instead of abandoning the work.
    const instruction = req.headers["x-lab-instruction"];
    if (options.lab && typeof instruction === "string"
        && (result.body.paymentState === "SETTLED" || result.body.paymentState === "REJECTED")) {
      await applyPurchaseInstruction(options.pool, parsed.data.runId, id, instruction);
    }
    // F1: only a paid request whose admission has committed can have its response dropped.
    if (options.lab && header !== undefined && result.body.paymentState === "SETTLED"
        && await dropAfterAdmission(options.lab, req, { runId: parsed.data.runId, orderId: id })) return;
    respond(res, result);
  }));
  // Explicitly precede any GET routes: Express otherwise implements HEAD through GET.
  router.all("/orders/:id/purchase", noMethod("POST"));
  router.head("/orders/:id", noMethod("GET"));
  router.get("/orders/:id", auth.either, handle(async (req, res) => {
    const id = req.params["id"];
    if (typeof id !== "string") throw new SafeError("not_found", "the order does not exist");
    const principal = res.locals["principal"] as Principal;
    respond(res, await service.status(id, principal.role === "operator"));
  }));
  router.head("/orders/:id/result", noMethod("GET"));
  router.get("/orders/:id/result", auth.either, handle(async (req, res) => {
    const id = req.params["id"];
    if (typeof id !== "string") throw new SafeError("not_found", "the order does not exist");
    const principal = res.locals["principal"] as Principal;
    const result = await service.result(id, principal.role === "operator");
    if ("pending" in result) {
      res.status(202).json({ error: "result_not_ready", orderId: result.pending.orderId,
        paymentState: result.pending.paymentState, executionState: result.pending.executionState });
      return;
    }
    // The exact stored canonical bytes; the strong validator is their SHA-256.
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("ETag", `"sha256-${result.sha256}"`);
    res.status(200).type("application/json; charset=utf-8").send(Buffer.from(result.text, "utf8"));
  }));
  return router;
}
