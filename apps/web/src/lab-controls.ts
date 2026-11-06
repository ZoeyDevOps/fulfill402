import type { ControlId } from "./view.ts";

/**
 * The only module that names the lab control routes (ADR-059). It is imported lazily and only in live
 * mode, so it is a separate chunk that recorded mode never loads; the M6 replay build excludes it.
 */
const ROUTES: Record<ControlId, { path: string; body: object }> = {
  BUY: { path: "commands/purchase", body: {} },
  F1: { path: "scenarios/drop-response", body: {} },
  F2: { path: "scenarios/duplicate-purchase", body: {} },
  F3: { path: "scenarios/crash-worker", body: { checkpoint: "worker_after_claim" } },
  F4: { path: "scenarios/restart-recover", body: {} },
};

export type ControlAnswer = { accepted: true } | { accepted: false; status: number; error: string };

export async function sendControl(runId: string, id: ControlId): Promise<ControlAnswer> {
  const route = ROUTES[id];
  try {
    const response = await fetch(`/api/lab/runs/${encodeURIComponent(runId)}/${route.path}`, {
      method: "POST", credentials: "same-origin", cache: "no-store",
      headers: { "Content-Type": "application/json", accept: "application/json" }, body: JSON.stringify(route.body),
    });
    if (response.status === 202) return { accepted: true };
    const body = (await response.json().catch(() => ({}))) as { error?: unknown };
    return { accepted: false, status: response.status, error: typeof body.error === "string" ? body.error : "unexpected_response" };
  } catch {
    return { accepted: false, status: 0, error: "unreachable" };
  }
}
