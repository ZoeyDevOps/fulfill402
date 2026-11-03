import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { decodePaymentSignatureHeader, encodePaymentSignatureHeader } from "@x402/core/http";
import type { PaymentRequired, SettleResponse } from "@x402/core/types";
import type { PaymentQuote } from "@fulfill402/contracts";
import { createBuyer, createX402Fixture, throwawayAddress, type X402Fixture } from "../../../../spikes/m0/src/x402-fixture.ts";
import { createBaseSepoliaAdapter, createSdkAuthorizationFactory, type BaseSepoliaAdapterOptions, type ReceiptProof } from "../../src/sdk.ts";
import type { Authorization, AuthorizationBinding } from "../../src/types.ts";

// The official SDK and HTTP facilitator run unchanged against the M0 stubbed chain.
// Receipt proofs below are injected synthetic observations, not live or funded settlement evidence.
let fx: X402Fixture;
const TRUSTED_ORIGIN = "http://127.0.0.1";
const ORDER_ID = "00000000-0000-4000-8000-000000000001";
beforeAll(async () => { fx = await createX402Fixture(); });
afterAll(async () => { await fx.close(); });
beforeEach(() => {
  fx.facilitator.requests.length = 0;
  fx.facilitator.settleDelayMs = 0;
  fx.chain.calls.length = 0;
  fx.chain.settleMode = "confirm";
});
afterEach(() => { vi.restoreAllMocks(); });

function proof(txHash: string, auth: { payer: string }, quote: PaymentQuote): ReceiptProof {
  return { success: true, canonical: true, network: quote.network, asset: quote.asset, payer: auth.payer,
    payTo: quote.payTo, amountAtomic: quote.amountAtomic, txHash, blockHash: `0x${"b".repeat(64)}`, confirmations: 2 };
}

async function prepared(overrides: Partial<Omit<BaseSepoliaAdapterOptions, "server">> = {}) {
  const quote: PaymentQuote = { mode: "base-sepolia", scheme: "exact", network: fx.requirements.network,
    asset: fx.requirements.asset.toLowerCase(), payTo: fx.seller.toLowerCase(), amountAtomic: fx.requirements.amount,
    resourceUrl: `${TRUSTED_ORIGIN}/api/orders/${ORDER_ID}/purchase`,
    quoteExpiresAt: new Date(Date.now() + 300_000).toISOString(), confirmationDepth: 2 };
  const confirmReceipt = vi.fn(async (txHash: string, auth: Authorization, terms: PaymentQuote) => proof(txHash, auth, terms));
  const adapter = createBaseSepoliaAdapter({ server: fx.server, confirmReceipt, ...overrides });
  const buyer = createBuyer();
  const factory = createSdkAuthorizationFactory(buyer.client, { origin: TRUSTED_ORIGIN, payTo: fx.seller });
  const header = await factory(adapter.challenge(quote), quote);
  const auth = adapter.decode(header, quote, buyer.address);
  return { quote, adapter, buyer, header, auth, confirmReceipt, factory };
}

describe("official SDK boundary with a stubbed chain", () => {
  it("creates one official authorization, verifies without settling, then confirms a distinct settlement call", async () => {
    const { quote, adapter, buyer, auth, header, confirmReceipt } = await prepared();
    expect(buyer.authorizationsCreated()).toBe(1);
    expect(decodePaymentSignatureHeader(header).x402Version).toBe(2);
    expect(await adapter.verify(auth, quote)).toBe(true);
    expect(fx.facilitator.requests).toEqual(["verify"]);
    expect(fx.chain.count("writeContract")).toBe(0);
    expect(confirmReceipt).not.toHaveBeenCalled();

    const result = await adapter.settle(auth, quote);
    expect(result).toEqual({ state: "settled", txHash: expect.stringMatching(/^0x[0-9a-f]{64}$/), receiptBlockHash: `0x${"b".repeat(64)}` });
    expect(fx.facilitator.requests).toEqual(["verify", "settle"]);
    expect(fx.chain.count("writeContract")).toBe(1);
    expect(confirmReceipt).toHaveBeenCalledTimes(1);
    expect(buyer.authorizationsCreated()).toBe(1);
  });

  it("does not treat an SDK success alone as sufficient receipt evidence", async () => {
    const confirmReceipt = vi.fn(async () => null);
    const { quote, adapter, auth } = await prepared({ confirmReceipt });
    expect(await adapter.verify(auth, quote)).toBe(true);
    expect(await adapter.settle(auth, quote)).toMatchObject({ state: "unresolved", txHash: expect.stringMatching(/^0x[0-9a-f]{64}$/) });
    expect(confirmReceipt).toHaveBeenCalledTimes(1);
    expect(fx.chain.count("writeContract")).toBe(1);
  });

  it.each([
    ["success", false], ["canonical", false], ["network", "eip155:8453"],
    ["asset", `0x${"4".repeat(40)}`], ["payer", `0x${"4".repeat(40)}`], ["payTo", `0x${"4".repeat(40)}`],
    ["amountAtomic", "10001"], ["txHash", `0x${"a".repeat(64)}`], ["blockHash", "0x1234"],
    ["confirmations", 1], ["confirmations", -1], ["confirmations", 2.5],
  ] as const)("keeps conflicting or insufficient receipt field %s=%s unresolved", async (field, value) => {
    const { quote, adapter, auth } = await prepared({ confirmReceipt: async (txHash, signed, terms) => ({ ...proof(txHash, signed, terms), [field]: value }) });
    expect(await adapter.verify(auth, quote)).toBe(true);
    expect(await adapter.settle(auth, quote)).toMatchObject({ state: "unresolved" });
  });

  it("keeps a receipt-reader error unresolved without losing a known transaction hash", async () => {
    const { quote, adapter, auth } = await prepared({ confirmReceipt: async () => { throw new Error("unavailable reader"); } });
    expect(await adapter.settle(auth, quote)).toMatchObject({ state: "unresolved", txHash: expect.stringMatching(/^0x[0-9a-f]{64}$/) });
  });

  it("keeps a repeated consumed authorization unresolved rather than crediting it twice", async () => {
    const { quote, adapter, auth, confirmReceipt } = await prepared();
    expect((await adapter.settle(auth, quote)).state).toBe("settled");
    expect((await adapter.settle(auth, quote)).state).toBe("unresolved");
    expect(confirmReceipt).toHaveBeenCalledTimes(1);
    // The direct second SDK call reaches the stub contract and is refused as nonce-used.
    // Application-level deduplication must prevent that dispatch before this boundary.
    expect(fx.chain.count("writeContract")).toBe(2);
    expect(fx.chain.isConsumed(auth.payer, auth.nonce)).toBe(true);
  });

  it.each(["settlement_pending", "invalid_exact_evm_nonce_already_used"])("never confirms an SDK %s response", async errorReason => {
    const { quote, adapter, auth, confirmReceipt } = await prepared();
    vi.spyOn(fx.server, "settlePayment").mockResolvedValueOnce({ success: false, errorReason,
      network: quote.network as `${string}:${string}`, payer: auth.payer, transaction: `0x${"c".repeat(64)}` });
    expect(await adapter.settle(auth, quote)).toEqual({ state: "unresolved", code: "settlement_unresolved", txHash: `0x${"c".repeat(64)}` });
    expect(confirmReceipt).not.toHaveBeenCalled();
  });

  it("keeps a thrown SDK settlement error unresolved with no automatic retry", async () => {
    const { quote, adapter, auth, confirmReceipt } = await prepared();
    const settle = vi.spyOn(fx.server, "settlePayment").mockRejectedValueOnce(new Error("settlement transport failed"));
    expect(await adapter.settle(auth, quote)).toEqual({ state: "unresolved", code: "settlement_unresolved" });
    expect(settle).toHaveBeenCalledTimes(1);
    expect(confirmReceipt).not.toHaveBeenCalled();
  });

  it.each([
    { payer: `0x${"4".repeat(40)}` }, { payer: undefined }, { network: "eip155:8453" },
    { transaction: "not-a-hash" }, { amount: "9999" }, { errorReason: "settlement_pending" },
  ])("rejects a conflicting SDK success response %j before reading a receipt", async changed => {
    const { quote, adapter, auth, confirmReceipt } = await prepared();
    vi.spyOn(fx.server, "settlePayment").mockResolvedValueOnce({ success: true, network: quote.network,
      payer: auth.payer, transaction: `0x${"d".repeat(64)}`, ...changed } as SettleResponse);
    expect((await adapter.settle(auth, quote)).state).toBe("unresolved");
    expect(confirmReceipt).not.toHaveBeenCalled();
  });

  it("requires the SDK-verified payer to match the signed payer", async () => {
    const { quote, adapter, auth } = await prepared();
    vi.spyOn(fx.server, "verifyPayment").mockResolvedValueOnce({ isValid: true, payer: throwawayAddress() });
    expect(await adapter.verify(auth, quote)).toBe(false);
  });

  it("uses official signature verification rather than trusting structurally valid signed fields", async () => {
    const { quote, adapter, auth } = await prepared();
    const forged = structuredClone(auth.payload);
    forged.payload["signature"] = `0x${"0".repeat(130)}`;
    const decoded = adapter.decode(encodePaymentSignatureHeader(forged), quote, auth.payer);
    expect(await adapter.verify(decoded, quote)).toBe(false);
    expect(fx.facilitator.requests).toEqual(["verify"]);
    expect(fx.chain.count("writeContract")).toBe(0);
  });

  it("rejects altered binding metadata before either SDK operation", async () => {
    const { quote, adapter, auth } = await prepared();
    const verify = vi.spyOn(fx.server, "verifyPayment");
    const settle = vi.spyOn(fx.server, "settlePayment");
    const changed = { ...auth, payer: throwawayAddress().toLowerCase() };
    expect(await adapter.verify(changed, quote)).toBe(false);
    expect((await adapter.settle(changed, quote)).state).toBe("unresolved");
    expect(verify).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();
  });

  it("refuses simulated quotes before any SDK or receipt operation", async () => {
    const { quote, adapter, auth, header, confirmReceipt } = await prepared();
    const verify = vi.spyOn(fx.server, "verifyPayment");
    const settle = vi.spyOn(fx.server, "settlePayment");
    const wrongMode = { ...quote, mode: "simulated" as const };
    expect(() => adapter.challenge(wrongMode)).toThrow("only accepts Base Sepolia");
    expect(() => adapter.decode(header, wrongMode, auth.payer)).toThrow("only accepts Base Sepolia");
    expect(await adapter.verify(auth, wrongMode)).toBe(false);
    expect((await adapter.settle(auth, wrongMode)).state).toBe("unresolved");
    expect((await adapter.reconcile(auth, wrongMode)).state).toBe("unresolved");
    expect(verify).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();
    expect(confirmReceipt).not.toHaveBeenCalled();
  });

  it("does not verify an expired immutable quote", async () => {
    const { quote, adapter, auth } = await prepared();
    const verify = vi.spyOn(fx.server, "verifyPayment");
    expect(await adapter.verify(auth, { ...quote, quoteExpiresAt: new Date(Date.now() - 1).toISOString() })).toBe(false);
    expect(verify).not.toHaveBeenCalled();
  });

  it("rejects a genuinely signed oversized authorization window before server verification", async () => {
    const { quote, adapter, buyer } = await prepared();
    const challenge = adapter.challenge(quote);
    // Sign a real longer-lived authorization, then restore the unsigned advertised terms.
    // Its signed expiry still fits the immutable quote, but exceeds the advertised 120 seconds.
    challenge.accepts[0]!.maxTimeoutSeconds = 240;
    const payload = await buyer.client.createPaymentPayload(challenge);
    payload.accepted.maxTimeoutSeconds = 120;
    const oversized = adapter.decode(encodePaymentSignatureHeader(payload), quote, buyer.address);
    expect(BigInt(oversized.validBefore)).toBeGreaterThan(BigInt(Math.floor(Date.now() / 1000)) + 120n);
    expect(BigInt(oversized.validBefore)).toBeLessThanOrEqual(BigInt(Math.floor(Date.parse(quote.quoteExpiresAt) / 1000)));
    const verify = vi.spyOn(fx.server, "verifyPayment");
    expect(await adapter.verify(oversized, quote)).toBe(false);
    expect(verify).not.toHaveBeenCalled();
  });

  it("reconciles only explicit confirmed evidence, without exposing a reusable payload or dispatching again", async () => {
    const reconcile = vi.fn(async (binding: AuthorizationBinding, quote: PaymentQuote) => proof(`0x${"e".repeat(64)}`, binding, quote));
    const { quote, adapter, auth } = await prepared({ reconcile });
    const settle = vi.spyOn(fx.server, "settlePayment");
    const expiredQuote = { ...quote, quoteExpiresAt: new Date(Date.now() - 1).toISOString() };
    expect(await adapter.reconcile(auth, expiredQuote)).toEqual({ state: "settled", txHash: `0x${"e".repeat(64)}`, receiptBlockHash: `0x${"b".repeat(64)}` });
    expect(reconcile.mock.calls[0]![0]).not.toHaveProperty("payload");
    expect(settle).not.toHaveBeenCalled();
  });

  it("leaves a missing optional reconciliation reader or missing observation unresolved", async () => {
    const first = await prepared();
    expect((await first.adapter.reconcile(first.auth, first.quote)).state).toBe("unresolved");
    const second = await prepared({ reconcile: async () => null });
    expect((await second.adapter.reconcile(second.auth, second.quote)).state).toBe("unresolved");
  });

  it("does not create an authorization for an unsupported challenge", async () => {
    const { quote, adapter, buyer, factory } = await prepared();
    const create = vi.spyOn(buyer.client, "createPaymentPayload");
    const challenge = adapter.challenge(quote);
    challenge.accepts[0]!.network = "eip155:8453";
    await expect(factory(challenge, quote)).rejects.toThrow("fixed policy");
    expect(create).not.toHaveBeenCalled();
    expect(buyer.authorizationsCreated()).toBe(1);
  });

  const OTHER_ADDRESS = `0x${"4".repeat(40)}`;
  it.each([
    ["a substituted payee", (c: PaymentRequired) => { c.accepts[0]!.payTo = OTHER_ADDRESS; }],
    ["a substituted asset", (c: PaymentRequired) => { c.accepts[0]!.asset = OTHER_ADDRESS; }],
    ["a changed amount", (c: PaymentRequired) => { c.accepts[0]!.amount = "10001"; }],
    ["a longer authorization timeout", (c: PaymentRequired) => { c.accepts[0]!.maxTimeoutSeconds = 3600; }],
    ["an extra signing-domain field", (c: PaymentRequired) => { c.accepts[0]!.extra = { ...c.accepts[0]!.extra, chainId: 1 }; }],
    ["a resource on another origin", (c: PaymentRequired) => { c.resource!.url = `http://198.51.100.7/api/orders/${ORDER_ID}/purchase`; }],
    ["a resource for another order", (c: PaymentRequired) => { c.resource!.url = `${TRUSTED_ORIGIN}/api/orders/00000000-0000-4000-8000-000000000002/purchase`; }],
  ] as const)("refuses a challenge with %s before the signer runs", async (_label, change) => {
    const { quote, adapter, buyer, factory } = await prepared();
    const create = vi.spyOn(buyer.client, "createPaymentPayload");
    const challenge = adapter.challenge(quote);
    change(challenge);
    await expect(factory(challenge, quote)).rejects.toThrow("payment terms do not match the fixed policy");
    expect(create).not.toHaveBeenCalled();
    expect(buyer.authorizationsCreated()).toBe(1);
  });

  it.each([
    ["payee", (quote: PaymentQuote): PaymentQuote => ({ ...quote, payTo: OTHER_ADDRESS })],
    ["origin", (quote: PaymentQuote): PaymentQuote => ({ ...quote, resourceUrl: `http://198.51.100.7/api/orders/${ORDER_ID}/purchase` })],
  ] as const)("refuses a retained quote whose %s differs from the trusted terms, even with a matching challenge", async (_label, substitute) => {
    const { quote, adapter, buyer, factory } = await prepared();
    const create = vi.spyOn(buyer.client, "createPaymentPayload");
    const substituted = substitute(quote);
    // The server consistently advertises the substituted terms; only the buyer's own configuration can catch it.
    const challenge = adapter.challenge(substituted);
    await expect(factory(challenge, substituted)).rejects.toThrow("payment terms do not match the fixed policy");
    expect(create).not.toHaveBeenCalled();
    expect(buyer.authorizationsCreated()).toBe(1);
  });

  it("issues no challenge and signs nothing once the quote ends before an authorization's 120 s lifetime", async () => {
    const { quote, adapter, buyer, factory } = await prepared();
    const challenge = adapter.challenge(quote);
    const create = vi.spyOn(buyer.client, "createPaymentPayload");
    // The official client would sign validBefore = now + 120 s, past this quote's end, so the server would refuse it.
    const ending = { ...quote, quoteExpiresAt: new Date(Date.now() + 100_000).toISOString() };
    expect(() => adapter.challenge(ending)).toThrow("before an authorization could expire");
    await expect(factory(challenge, ending)).rejects.toThrow("payment terms do not match the fixed policy");
    expect(create).not.toHaveBeenCalled();
    expect(buyer.authorizationsCreated()).toBe(1);
    // With more than 120 s left the same terms are signed, and the server's decoder accepts the result.
    const header = await factory(adapter.challenge(quote), quote);
    expect(adapter.decode(header, quote, buyer.address).validBefore).toMatch(/^[0-9]+$/);
  });

  it("refuses malformed trusted terms when the factory is created", () => {
    const buyer = createBuyer();
    for (const trusted of [
      { origin: "not a url", payTo: fx.seller },
      { origin: "ftp://127.0.0.1", payTo: fx.seller },
      { origin: `${TRUSTED_ORIGIN}/api`, payTo: fx.seller },
      { origin: TRUSTED_ORIGIN, payTo: "0x1234" },
    ]) {
      expect(() => createSdkAuthorizationFactory(buyer.client, trusted)).toThrow("trusted buyer payment terms are invalid");
    }
    expect(buyer.authorizationsCreated()).toBe(0);
  });

  it("does not retry SDK authorization creation or expose its thrown details", async () => {
    const { quote, adapter, buyer, factory } = await prepared();
    const create = vi.spyOn(buyer.client, "createPaymentPayload").mockRejectedValueOnce(new Error("private signer detail"));
    await expect(factory(adapter.challenge(quote), quote)).rejects.toThrow("payment terms do not match the fixed policy");
    expect(create).toHaveBeenCalledTimes(1);
    expect(buyer.authorizationsCreated()).toBe(1);
  });
});
