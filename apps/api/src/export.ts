import type express from "express";
import type { RequestHandler, Response } from "express";
import type pg from "pg";
import { serializeTrace, validateTrace } from "@fulfill402/contracts";
import { readTrace } from "@fulfill402/db";
import type { Logger } from "@fulfill402/runtime";
import type { AuthService } from "./auth.ts";

/**
 * M6 operator trace export (ADR-066): GET /api/runs/:runId/export returns the run's committed events as
 * a `fulfill402.trace.v1` file, projected through the shared allowlist and validated before it leaves.
 *
 * Only the operator session may export. Every other request — no credential, the buyer bearer, an
 * expired or revoked session, a malformed id — receives the same 404 `not_found` as an unknown run, and
 * the run is looked up only after the principal is accepted, so a refusal never reveals whether the run
 * exists.
 */
export interface ExportSurface {
  pool: pg.Pool;
  auth: AuthService;
  logger?: Logger;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function notFound(res: Response): void {
  res.status(404).set("Cache-Control", "no-store").json({ error: "not_found" });
}

export function mountExport(router: express.Router, surface: ExportSurface): void {
  const { pool, auth } = surface;
  const refuse: RequestHandler = (_req, res) => { res.status(405).set("Allow", "GET").json({ error: "method_not_allowed" }); };
  router.head("/runs/:runId/export", refuse);
  router.get("/runs/:runId/export", async (req, res, next) => {
    try {
      const principal = await auth.identify(req);
      const runId = req.params["runId"];
      if (principal?.role !== "operator" || typeof runId !== "string" || !UUID.test(runId)) { notFound(res); return; }
      const trace = await readTrace(pool, runId);
      if (!trace) { notFound(res); return; }
      const text = serializeTrace(trace);
      const checked = validateTrace(trace, { runId, text });
      if (!checked.ok) {
        // Fail closed: nothing of an export that does not validate leaves the API. Only the rule is logged.
        surface.logger?.error({ event: "trace_export_refused", reason: checked.reason, at: checked.at }, "the run's trace did not validate and was not exported");
        res.status(checked.reason === "too_large" ? 422 : 500).json({ error: checked.reason === "too_large" ? "trace_too_large" : "internal" });
        return;
      }
      res.status(200).set({ "Cache-Control": "no-store", "Content-Disposition": `attachment; filename="fulfill402-trace-${runId}.json"` })
        .type("application/json; charset=utf-8").send(Buffer.from(text, "utf8"));
    } catch (error) {
      next(error);
    }
  });
  router.all("/runs/:runId/export", refuse);
}
