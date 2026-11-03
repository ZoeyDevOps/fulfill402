import { healthResponseSchema, type HealthResponse } from "@fulfill402/contracts";

export type HealthState =
  | { kind: "loading" }
  | { kind: "loaded"; health: HealthResponse }
  | { kind: "failed"; reason: "unreachable" | "unexpected_response" };

/** Reads /api/health from the same origin and accepts only the documented shape. */
export async function fetchHealth(fetcher: typeof fetch = fetch): Promise<HealthState> {
  let response: Response;
  try {
    response = await fetcher("/api/health", { headers: { accept: "application/json" }, cache: "no-store" });
  } catch {
    return { kind: "failed", reason: "unreachable" };
  }
  try {
    const parsed = healthResponseSchema.safeParse(await response.json());
    return parsed.success ? { kind: "loaded", health: parsed.data } : { kind: "failed", reason: "unexpected_response" };
  } catch {
    return { kind: "failed", reason: "unexpected_response" };
  }
}
