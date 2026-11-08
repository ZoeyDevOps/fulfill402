import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { BrowserContext, Page, Request } from "@playwright/test";

/** Shared by the static-only proof and the walkthrough: the built replay, its static path set and a request guard. */
export const BASE_PATH = "/fulfill402/";
export const BUILD_DIR = fileURLToPath(new URL("../../build/replay", import.meta.url));
export const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));

/** Everything the replay may request: the page, its hashed assets and trace files. Nothing else exists. */
export const STATIC_PATH = /^\/fulfill402\/(?:index\.html|assets\/[A-Za-z0-9._-]+\.(?:js|css)|traces\/[A-Za-z0-9-]{1,40}\.json)?$/;

export interface ObservedRequest {
  method: string;
  url: string;
  path: string;
  resourceType: string;
  reason?: "non_get" | "foreign_origin" | "api_path" | "query" | "outside_static_set" | "websocket";
}

export interface RequestGuard {
  requests: ObservedRequest[];
  violations: ObservedRequest[];
}

function observe(request: Request): ObservedRequest {
  const url = new URL(request.url());
  return { method: request.method(), url: url.origin + url.pathname, path: url.pathname, resourceType: request.resourceType() };
}

/** Why a request is outside the static set, or null when it is a plain same-origin GET of a static path. */
function classify(request: Request, origin: string): NonNullable<ObservedRequest["reason"]> | null {
  const url = new URL(request.url());
  if (request.method() !== "GET") return "non_get";
  if (url.origin !== origin) return "foreign_origin";
  if (url.pathname.includes("/api/")) return "api_path";
  if (url.search !== "") return "query";
  return STATIC_PATH.test(url.pathname) ? null : "outside_static_set";
}

/**
 * Records every request of the context and lets through only same-origin GETs of static paths without
 * a query; anything else is recorded as a violation and aborted, so the test fails instead of a live
 * request succeeding. Any WebSocket, from an existing or a later page, is a violation and is blocked.
 */
export async function guardStaticRequests(context: BrowserContext, origin: string): Promise<RequestGuard> {
  const guard: RequestGuard = { requests: [], violations: [] };
  context.on("request", request => { guard.requests.push(observe(request)); });
  const websocket = (raw: string) => {
    const url = new URL(raw);
    guard.violations.push({ method: "GET", url: url.origin + url.pathname, path: url.pathname, resourceType: "websocket", reason: "websocket" });
  };
  // Every WebSocket of the context, including pages opened before the guard, is recorded and never
  // connected to its server: without connectToServer() the route keeps the socket page-side only.
  await context.routeWebSocket(/.*/, socket => {
    websocket(socket.url());
    socket.close({ code: 1008, reason: "static replay" });
  });
  const watch = (page: Page) => page.on("websocket", socket => websocket(socket.url()));
  for (const page of context.pages()) watch(page);
  context.on("page", watch);
  await context.route("**/*", async route => {
    const reason = classify(route.request(), origin);
    if (reason === null) return route.fallback();
    guard.violations.push({ ...observe(route.request()), reason });
    return route.abort("blockedbyclient");
  });
  return guard;
}

export interface BuiltScenario {
  id: string;
  title: string;
  file: string;
  runId: string;
  provenance: string;
  revision: string;
  eventCount: number;
  text: string;
}

/** The built manifest and the trace bytes it names; a missing build is an error, never a skip. */
export function readBuiltReplay(): { scenarios: BuiltScenario[] } {
  const manifestPath = join(BUILD_DIR, "traces", "index.json");
  if (!existsSync(join(BUILD_DIR, "index.html")) || !existsSync(manifestPath)) throw new Error("run pnpm replay:build first");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { scenarios: Omit<BuiltScenario, "eventCount" | "text">[] };
  return {
    scenarios: manifest.scenarios.map(scenario => {
      const text = readFileSync(join(BUILD_DIR, scenario.file), "utf8");
      const { eventCount } = JSON.parse(text) as { eventCount: number };
      return { id: scenario.id, title: scenario.title, file: scenario.file, runId: scenario.runId, provenance: scenario.provenance, revision: scenario.revision, eventCount, text };
    }),
  };
}

/** Path → number of requests, for the evidence attachment. */
export function distinctPaths(requests: readonly ObservedRequest[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const request of requests) counts[request.path] = (counts[request.path] ?? 0) + 1;
  return counts;
}
