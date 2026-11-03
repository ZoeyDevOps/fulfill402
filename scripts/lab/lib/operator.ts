import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "./paths.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SESSION = /^(f402_session=f402_session_[0-9a-f]{64});/;

/** SHA-256 of the bundled fixture, which the API requires a run to name. */
export function fixtureHash(root: string = REPO_ROOT): string {
  return createHash("sha256").update(readFileSync(join(root, "fixtures", "synthetic-sales-v1.csv"))).digest("hex");
}

export type RunOutcome =
  | { kind: "created"; runId: string }
  | { kind: "active"; runId: string }
  | { kind: "failed"; reason: "unreachable" | "login_refused" | "rejected" | "unexpected_response" };

/**
 * Creates the lab's one active simulated run as the local operator. The bootstrap code from
 * lab:init is exchanged for a session cookie (POST /api/session), the cookie creates the run
 * (POST /api/runs) and the session is revoked again. When a run is already active, its id is
 * returned instead. Requests carry the browser Origin the API requires for cookie mutations; the
 * code and the cookie are never part of the outcome.
 */
export async function createSimulatedRun(options: { origin: string; code: string; fixtureHash: string; fetch?: typeof fetch }): Promise<RunOutcome> {
  const request = options.fetch ?? fetch;
  const headers = { "Content-Type": "application/json", Origin: options.origin };
  let login: Response;
  try {
    login = await request(`${options.origin}/api/session`, {
      method: "POST",
      headers,
      body: JSON.stringify({ code: options.code }),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return { kind: "failed", reason: "unreachable" };
  }
  if (login.status !== 201) return { kind: "failed", reason: login.status === 401 || login.status === 429 ? "login_refused" : "unexpected_response" };
  const cookie = SESSION.exec(login.headers.get("set-cookie") ?? "")?.[1];
  if (!cookie) return { kind: "failed", reason: "unexpected_response" };
  const session = { ...headers, Cookie: cookie };
  try {
    const created = await request(`${options.origin}/api/runs`, {
      method: "POST",
      headers: session,
      body: JSON.stringify({ paymentMode: "simulated", fixtureHash: options.fixtureHash }),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await created.json().catch(() => undefined)) as { runId?: unknown; error?: unknown } | undefined;
    if (created.status === 201 && typeof body?.runId === "string" && UUID.test(body.runId)) return { kind: "created", runId: body.runId };
    if (created.status === 409 && body?.error === "active_run_exists" && typeof body.runId === "string" && UUID.test(body.runId)) {
      return { kind: "active", runId: body.runId };
    }
    return { kind: "failed", reason: created.status === 400 ? "rejected" : "unexpected_response" };
  } catch {
    return { kind: "failed", reason: "unreachable" };
  } finally {
    await request(`${options.origin}/api/session`, { method: "DELETE", headers: session, redirect: "error", signal: AbortSignal.timeout(10_000) }).catch(() => undefined);
  }
}
