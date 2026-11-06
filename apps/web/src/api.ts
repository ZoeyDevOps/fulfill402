import type { DashboardSnapshot, DisplayEvent } from "@fulfill402/contracts";
import type { SnapshotState } from "./view.ts";

/** Same-origin operator reads; the session cookie is HttpOnly and never visible to this code. */
export async function fetchSnapshot(fetcher: typeof fetch = (i, o) => fetch(i, o)): Promise<SnapshotState> {
  let response: Response;
  try {
    response = await fetcher("/api/dashboard", { headers: { accept: "application/json" }, cache: "no-store", credentials: "same-origin" });
  } catch {
    return { kind: "failed", reason: "unreachable" };
  }
  if (response.status === 401) return { kind: "signed_out" };
  try {
    const body = (await response.json()) as DashboardSnapshot;
    return response.ok && typeof body === "object" && body !== null && "cursor" in body ? { kind: "loaded", snapshot: body } : { kind: "failed", reason: "unexpected_response" };
  } catch {
    return { kind: "failed", reason: "unexpected_response" };
  }
}

export async function signIn(code: string): Promise<"ok" | "invalid" | "limited" | "unreachable"> {
  try {
    const response = await fetch("/api/session", { method: "POST", credentials: "same-origin", cache: "no-store",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }) });
    return response.status === 201 ? "ok" : response.status === 429 ? "limited" : "invalid";
  } catch {
    return "unreachable";
  }
}

/** The first bytes of the stored canonical report, read through the authenticated result route. */
export async function fetchReportPreview(orderId: string): Promise<string | null> {
  try {
    const response = await fetch(`/api/orders/${encodeURIComponent(orderId)}/result`, { credentials: "same-origin", cache: "no-store" });
    if (response.status !== 200) return null;
    const text = await response.text();
    return text.length > 1200 ? `${text.slice(0, 1200)}…` : text;
  } catch {
    return null;
  }
}

/** Recorded mode reads a trace next to the page and nothing else (no API request). */
export async function fetchRecordedTrace(): Promise<DisplayEvent[]> {
  const response = await fetch("./trace.json", { cache: "no-store", credentials: "omit" });
  if (!response.ok) throw new Error("trace_unavailable");
  const body = (await response.json()) as { events?: unknown };
  if (!Array.isArray(body.events)) throw new Error("trace_invalid");
  return body.events as DisplayEvent[];
}
