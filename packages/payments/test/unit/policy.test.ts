import { randomUUID } from "node:crypto";
import { decodePaymentSignatureHeader, encodePaymentSignatureHeader } from "@x402/core/http";
import { describe, expect, it } from "vitest";
import { SafeError } from "@fulfill402/contracts";
import { authorizationWindowValid, createQuote, createSimulatedAuthorization, decodeAuthorization, SIMULATED_PAYER, validateQuotePolicy } from "../../src/index.ts";

const origin = "http://127.0.0.1:3402";
const quote = () => createQuote(`${origin}/api/orders/${randomUUID()}/purchase`);
function mutate(terms: ReturnType<typeof quote>, change: (value: ReturnType<typeof decodePaymentSignatureHeader>) => void): string {
  const value = decodePaymentSignatureHeader(createSimulatedAuthorization(terms));
  change(value);
  return encodePaymentSignatureHeader(value);
}
function policyError(work: () => unknown): void {
  try { work(); throw new Error("expected rejection"); }
  catch (error) { expect(error).toBeInstanceOf(SafeError); expect((error as SafeError).code).toBe("payment_policy_rejected"); }
}
describe("fixed payment policy", () => {
  it.each(["network", "asset", "payTo", "amountAtomic"] as const)("rejects a changed %s before authorization creation", field => {
    const terms = quote();
    const bad = { ...terms, [field]: field === "amountAtomic" ? "20000" : field === "network" ? "eip155:1" : `0x${"9".repeat(40)}` };
    policyError(() => validateQuotePolicy(bad, { mode: "simulated", origin }));
    policyError(() => createSimulatedAuthorization(bad));
  });
  it("rejects changed signed policy and a real payload crossing into simulation", () => {
    const terms = quote();
    for (const field of ["network", "asset", "payTo", "amount"] as const) {
      const header = mutate(terms, value => {
        if (field === "network") value.accepted.network = "eip155:1";
        else value.accepted[field] = field === "amount" ? "99999" : `0x${"9".repeat(40)}`;
      });
      policyError(() => decodeAuthorization(header, terms, SIMULATED_PAYER));
    }
    policyError(() => decodeAuthorization(mutate(terms, value => { delete value.payload["simulation"]; }), terms, SIMULATED_PAYER));
  });
  it("bounds authorization lifetime by immutable quote and advertised timeout", () => {
    const terms = quote();
    const tooLong = mutate(terms, value => {
      (value.payload["authorization"] as Record<string, string>)["validBefore"] = String(Math.floor(Date.now() / 1000) + 86_400);
    });
    policyError(() => decodeAuthorization(tooLong, terms, SIMULATED_PAYER));
    const beyondTimeout = mutate(terms, value => {
      (value.payload["authorization"] as Record<string, string>)["validBefore"] = String(Math.floor(Date.now() / 1000) + 240);
    });
    expect(authorizationWindowValid(decodeAuthorization(beyondTimeout, terms, SIMULATED_PAYER), terms)).toBe(false);
  });
  it("retains the original fingerprint for lookup after authorization expiry", () => {
    const terms = quote();
    const header = createSimulatedAuthorization(terms);
    const original = decodeAuthorization(header, terms, SIMULATED_PAYER);
    const expiredNow = Date.parse(terms.quoteExpiresAt) + 1000;
    expect(authorizationWindowValid(original, terms, expiredNow)).toBe(false);
    expect(decodeAuthorization(header, terms, SIMULATED_PAYER).digest).toBe(original.digest);
  });
  it("does not expose malformed authorization material in errors", () => {
    const secret = "sensitive-signed-content";
    try { decodeAuthorization(secret, quote(), SIMULATED_PAYER); }
    catch (error) { expect((error as Error).message).not.toContain(secret); return; }
    throw new Error("expected malformed material to be rejected");
  });
});
