import { healthResponseSchema } from "@fulfill402/contracts";

export type ApiSummary = { reachable: true; status: "ready" | "unavailable"; paymentMode: string } | { reachable: false };

/** Reads the API health probe; any failure is "unreachable", never an assumed state. */
export async function checkApi(baseUrl: string, timeoutMs = 3000): Promise<ApiSummary> {
  try {
    const response = await fetch(new URL("/api/health", baseUrl), { signal: AbortSignal.timeout(timeoutMs), headers: { accept: "application/json" } });
    const parsed = healthResponseSchema.safeParse(await response.json());
    if (!parsed.success) return { reachable: false };
    return { reachable: true, status: parsed.data.status, paymentMode: parsed.data.paymentMode };
  } catch {
    return { reachable: false };
  }
}
