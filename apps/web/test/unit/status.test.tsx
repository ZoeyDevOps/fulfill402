import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CAPABILITY_NOTICE, SIMULATED_PAYMENTS_LABEL, type HealthResponse } from "@fulfill402/contracts";
import { StatusView } from "../../src/App.tsx";
import { fetchHealth } from "../../src/health.ts";

const health: HealthResponse = {
  service: "fulfill402-api",
  status: "ready",
  milestone: "M7",
  paymentMode: "simulated",
  paymentsLabel: "SIMULATED PAYMENTS",
  capabilities: { purchases: "simulated_admission", execution: "durable" },
  database: "ok",
  schema: { compatible: true, version: 3, queue: "compatible" },
  checkedAt: "2026-10-20T12:00:00.000Z",
};

const respond =
  (body: unknown, status = 200) =>
  async () =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("status page", () => {
  it("always shows the simulated-payments label and the current capability notice", () => {
    for (const state of [
      { kind: "loading" } as const,
      { kind: "failed", reason: "unreachable" } as const,
      { kind: "loaded", health } as const,
    ]) {
      const html = renderToStaticMarkup(<StatusView state={state} />);
      expect(html).toContain(SIMULATED_PAYMENTS_LABEL);
      expect(html).toContain(
        "This build supports simulated paid admission, durable report execution, settlement reconciliation and authenticated result reads. Funded Base Sepolia payments remain unavailable.",
      );
      expect(CAPABILITY_NOTICE).toBe(
        "This build supports simulated paid admission, durable report execution, settlement reconciliation and authenticated result reads. Funded Base Sepolia payments remain unavailable.",
      );
      expect(html).not.toContain("M3b");
      expect(CAPABILITY_NOTICE).not.toContain("M3b");
      expect(html).not.toContain("Funded Base Sepolia payments are available");
      expect(html).not.toContain("not implemented in M1");
      expect(html).toContain("no simulated value is a transaction");
    }
  });

  it("shows unknown rather than invented values when the API is unreachable", () => {
    const html = renderToStaticMarkup(<StatusView state={{ kind: "failed", reason: "unreachable" }} />);
    expect(html).toContain("<dd>unreachable</dd>");
    expect(html.match(/<dd>unknown<\/dd>/g)).toHaveLength(4);
    expect(html).not.toMatch(/<dd>0<\/dd>|ready|compatible/);
  });

  it("renders the reported state", () => {
    const html = renderToStaticMarkup(<StatusView state={{ kind: "loaded", health }} />);
    expect(html).toContain("<dd>ready</dd>");
    expect(html).toContain("<dd>version 3, compatible</dd>");
    expect(html).toContain("<dd>simulated</dd>");
    expect(html).toContain('<h2 id="notice-heading">Milestone M7</h2>');
  });
});

describe("health client", () => {
  it("accepts only the documented health shape", async () => {
    expect(await fetchHealth(respond(health) as typeof fetch)).toEqual({ kind: "loaded", health });
    expect(
      await fetchHealth(respond({ ...health, status: "unavailable", database: "unreachable" }, 503) as typeof fetch),
    ).toMatchObject({ kind: "loaded" });
    expect(await fetchHealth(respond({ ...health, databaseUrl: "postgres://x" }) as typeof fetch)).toEqual({
      kind: "failed",
      reason: "unexpected_response",
    });
    expect(await fetchHealth(respond({ ...health, paymentMode: "mainnet" }) as typeof fetch)).toEqual({
      kind: "failed",
      reason: "unexpected_response",
    });
    expect(await fetchHealth(respond({ ...health, milestone: "M1" }) as typeof fetch)).toEqual({
      kind: "failed",
      reason: "unexpected_response",
    });
    expect(
      await fetchHealth(
        respond({ ...health, capabilities: { ...health.capabilities, purchases: "funded" } }) as typeof fetch,
      ),
    ).toEqual({ kind: "failed", reason: "unexpected_response" });
    expect(await fetchHealth((async () => new Response("<html>")) as typeof fetch)).toEqual({
      kind: "failed",
      reason: "unexpected_response",
    });
    expect(await fetchHealth((async () => Promise.reject(new TypeError("offline"))) as typeof fetch)).toEqual({
      kind: "failed",
      reason: "unreachable",
    });
  });
});
