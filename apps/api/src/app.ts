import { existsSync } from "node:fs";
import { extname, join } from "node:path";
import express, { type ErrorRequestHandler, type RequestHandler } from "express";
import { SafeError, type HealthResponse } from "@fulfill402/contracts";
import { errorFields, type Logger } from "@fulfill402/runtime";
import { createLabRouter } from "./lab.ts";
import { createPurchaseRouter, type PurchaseSurface } from "./routes.ts";

export interface HealthProbe {
  (): Promise<{ status: number; body: HealthResponse }>;
}

export interface AppOptions {
  health: HealthProbe;
  webDistDir: string;
  logger: Logger;
  /** Omitted only by isolated tests of the static/health surface. Production always supplies it. */
  purchase?: PurchaseSurface;
}

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "object-src 'none'",
].join("; ");

const securityHeaders: RequestHandler = (_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader("Content-Security-Policy", CONTENT_SECURITY_POLICY);
  next();
};

/** Refuses to start without the built dashboard, so the lab never serves a half-built UI. */
export function assertUiAssets(webDistDir: string): void {
  if (!existsSync(join(webDistDir, "index.html"))) {
    throw new SafeError("ui_assets_missing", "the built dashboard is missing; run pnpm build first");
  }
}

/**
 * Health and built assets are public; the optional purchase surface enforces local authentication.
 */
export function createApp(options: AppOptions): express.Express {
  assertUiAssets(options.webDistDir);
  const app = express();
  app.disable("x-powered-by");
  app.disable("etag");
  app.set("trust proxy", false);
  app.use(securityHeaders);

  app.get("/api/health", async (_req, res, next) => {
    try {
      const { status, body } = await options.health();
      res.status(status).setHeader("Cache-Control", "no-store").json(body);
    } catch (error) {
      next(error);
    }
  });
  app.all("/api/health", (_req, res) => {
    res.status(405).setHeader("Allow", "GET, HEAD").json({ error: "method_not_allowed" });
  });
  // Lab controls exist only in a lab-enabled runtime; otherwise /api/lab is an unknown path (404).
  if (options.purchase?.lab) app.use("/api/lab", createLabRouter(options.purchase.lab));
  if (options.purchase) app.use("/api", createPurchaseRouter({ logger: options.logger, ...options.purchase }));
  app.use("/api", (_req, res) => {
    res.status(404).setHeader("Cache-Control", "no-store").json({ error: "not_found" });
  });

  app.use(express.static(options.webDistDir, { index: false, redirect: false, dotfiles: "ignore", fallthrough: true }));
  // Client-side routes get the app shell; a missing file (anything with an extension) is a 404.
  app.get("/{*path}", (req, res, next) => {
    if (extname(req.path) !== "") return next();
    res.setHeader("Cache-Control", "no-store");
    res.sendFile("index.html", { root: options.webDistDir });
  });
  app.use((_req, res) => {
    res.status(404).json({ error: "not_found" });
  });

  const errors: ErrorRequestHandler = (error, _req, res, _next) => {
    const status = typeof error?.status === "number" && error.status >= 400 && error.status < 500 ? 400 : 500;
    if (status === 500) options.logger.error({ event: "request_failed", ...errorFields(error) }, "request failed");
    res.status(status).json({ error: status === 400 ? "invalid_request" : "internal" });
  };
  app.use(errors);
  return app;
}
