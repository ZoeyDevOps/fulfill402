import type { x402Client } from "@x402/core/client";
import { encodePaymentSignatureHeader } from "@x402/core/http";
import type { x402ResourceServer } from "@x402/core/server";
import type { PaymentRequired, PaymentRequirements } from "@x402/core/types";
import { BASE_SEPOLIA_NETWORK, SafeError, type PaymentQuote } from "@fulfill402/contracts";
import { authorizationWindowValid, createChallenge, decodeAuthorization, DEFAULT_AMOUNT, DEFAULT_ASSET, requirementsFor, validateQuotePolicy } from "./policy.ts";
import type { Authorization, AuthorizationBinding, PaymentAdapter, SettlementOutcome } from "./types.ts";

/** The injected reader must establish these facts from the expected authorization and receipt. */
export interface ReceiptProof {
  success: boolean;
  canonical: boolean;
  network: string;
  asset: string;
  payer: string;
  payTo: string;
  amountAtomic: string;
  txHash: string;
  blockHash: string;
  confirmations: number;
}

export interface BaseSepoliaAdapterOptions {
  server: x402ResourceServer;
  confirmReceipt(txHash: string, auth: Authorization, quote: PaymentQuote): Promise<ReceiptProof | null>;
  /** This reader must identify the binding's transfer; a nonce-used flag alone is insufficient. */
  reconcile?(binding: AuthorizationBinding, quote: PaymentQuote): Promise<ReceiptProof | null>;
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const HASH = /^0x[0-9a-fA-F]{64}$/;
const UINT = /^(0|[1-9][0-9]{0,77})$/;
const BINDING_KEYS = ["mode", "network", "asset", "payer", "nonce", "digest", "validAfter", "validBefore"] as const;

function rejected(): never { throw new SafeError("payment_policy_rejected", "payment terms do not match the fixed policy"); }
function address(value: unknown): string | null { return typeof value === "string" && ADDRESS.test(value) ? value.toLowerCase() : null; }
function hash(value: unknown): string | undefined { return typeof value === "string" && HASH.test(value) ? value.toLowerCase() : undefined; }
function unresolved(txHash?: string): SettlementOutcome {
  return { state: "unresolved", code: "settlement_unresolved", ...(txHash ? { txHash } : {}) };
}

/** Static policy remains checkable after expiry, when a prior dispatch still needs reconciliation. */
function snapshotQuote(quote: PaymentQuote): PaymentQuote {
  if (quote.mode !== "base-sepolia") throw new SafeError("unsupported_profile", "the SDK adapter only accepts Base Sepolia payments");
  let resource: URL;
  try { resource = new URL(quote.resourceUrl); } catch { rejected(); }
  if (quote.network !== BASE_SEPOLIA_NETWORK || quote.scheme !== "exact" ||
      address(quote.asset) !== DEFAULT_ASSET || quote.asset !== quote.asset.toLowerCase() ||
      !address(quote.payTo) || quote.payTo !== quote.payTo.toLowerCase() ||
      quote.amountAtomic !== DEFAULT_AMOUNT || !Number.isSafeInteger(quote.confirmationDepth) || quote.confirmationDepth < 1 ||
      !Number.isFinite(Date.parse(quote.quoteExpiresAt)) || !["http:", "https:"].includes(resource!.protocol) ||
      resource!.username || resource!.password || resource!.search || resource!.hash ||
      !/^\/api\/orders\/[0-9a-f-]{36}\/purchase$/.test(resource!.pathname)) rejected();
  return Object.freeze({ ...quote });
}

function snapshotBinding(auth: AuthorizationBinding, quote: PaymentQuote): AuthorizationBinding {
  if (auth.mode !== "base-sepolia" || auth.network !== quote.network || auth.asset !== quote.asset ||
      !address(auth.payer) || auth.payer !== auth.payer.toLowerCase() || !hash(auth.nonce) ||
      !/^[0-9a-f]{64}$/.test(auth.digest) || !UINT.test(auth.validAfter) || !UINT.test(auth.validBefore) ||
      BigInt(auth.validBefore) >= 2n ** 256n || BigInt(auth.validBefore) <= BigInt(auth.validAfter)) rejected();
  // Copy only durable binding fields; never pass a caller's extra reusable payload to a reconciler.
  return Object.freeze({ mode: auth.mode, network: auth.network, asset: auth.asset, payer: auth.payer,
    nonce: auth.nonce, digest: auth.digest, validAfter: auth.validAfter, validBefore: auth.validBefore });
}

function snapshotAuthorization(auth: Authorization, quote: PaymentQuote): Authorization {
  snapshotBinding(auth, quote);
  const decoded = decodeAuthorization(encodePaymentSignatureHeader(auth.payload), quote, auth.payer);
  if (BINDING_KEYS.some(key => decoded[key] !== auth[key])) rejected();
  return Object.freeze(decoded);
}

function confirmed(proof: ReceiptProof | null, auth: AuthorizationBinding, quote: PaymentQuote, expectedHash?: string): SettlementOutcome {
  if (!proof || proof.success !== true || proof.canonical !== true || proof.network !== quote.network ||
      address(proof.asset) !== quote.asset || address(proof.payer) !== auth.payer ||
      address(proof.payTo) !== quote.payTo || proof.amountAtomic !== quote.amountAtomic ||
      !Number.isSafeInteger(proof.confirmations) || proof.confirmations < quote.confirmationDepth) return unresolved(expectedHash);
  const txHash = hash(proof.txHash);
  const blockHash = hash(proof.blockHash);
  if (!txHash || !blockHash || (expectedHash && txHash !== expectedHash)) return unresolved(expectedHash);
  return { state: "settled", txHash, receiptBlockHash: blockHash };
}

/**
 * The official exact client signs `validBefore = now + maxTimeoutSeconds`, and an authorization may
 * not outlive its quote, so a quote ending sooner can no longer be paid: nothing is issued or signed for it.
 */
function payableNow(quote: PaymentQuote): boolean {
  return Date.parse(quote.quoteExpiresAt) >= Date.now() + requirementsFor(quote).maxTimeoutSeconds * 1000;
}

/** SDK verification and settlement stay separate, outside application transactions. No signer or RPC is configured here. */
export function createBaseSepoliaAdapter(options: BaseSepoliaAdapterOptions): PaymentAdapter {
  return {
    mode: "base-sepolia",
    challenge(quote) {
      const expected = snapshotQuote(quote);
      if (!payableNow(expected)) throw new SafeError("quote_expired", "the quote ends before an authorization could expire");
      return createChallenge(expected);
    },
    decode(header, quote, expectedPayer) { return decodeAuthorization(header, snapshotQuote(quote), expectedPayer); },
    async verify(auth, quote) {
      try {
        const expected = snapshotQuote(quote);
        const signed = snapshotAuthorization(auth, expected);
        if (!authorizationWindowValid(signed, expected)) return false;
        const result = await options.server.verifyPayment(signed.payload, requirementsFor(expected));
        return result.isValid === true && address(result.payer) === signed.payer;
      } catch { return false; }
    },
    async settle(auth, quote) {
      let txHash: string | undefined;
      try {
        const expected = snapshotQuote(quote);
        const signed = snapshotAuthorization(auth, expected);
        const result = await options.server.settlePayment(signed.payload, requirementsFor(expected));
        if (result.network === expected.network && address(result.payer) === signed.payer) txHash = hash(result.transaction);
        if (result.success !== true || result.errorReason !== undefined || result.errorMessage !== undefined || !txHash ||
            (result.amount !== undefined && result.amount !== expected.amountAtomic)) return unresolved(txHash);
        return confirmed(await options.confirmReceipt(txHash, signed, expected), signed, expected, txHash);
      } catch { return unresolved(txHash); }
    },
    async reconcile(binding, quote) {
      try {
        const expected = snapshotQuote(quote);
        const durable = snapshotBinding(binding, expected);
        if (!options.reconcile) return unresolved();
        return confirmed(await options.reconcile(durable, expected), durable, expected);
      } catch { return unresolved(); }
    },
  };
}

/** Terms the buyer trusts from its own configuration, never from a server response. */
export interface TrustedPaymentTerms {
  /** The API origin the buyer is configured to pay; the retained order URL must belong to it. */
  origin: string;
  /** The payee the buyer agreed to pay. */
  payTo: string;
}

const REQUIREMENT_EXTRA_KEYS = ["name", "version"];

/** The challenge must ask for exactly what the retained quote describes: no field may differ. */
function sameRequirements(accepted: PaymentRequirements, expected: PaymentRequirements): boolean {
  const extra = accepted.extra ?? {};
  return accepted.scheme === expected.scheme && accepted.network === expected.network
    && address(accepted.asset) === address(expected.asset) && address(accepted.payTo) === address(expected.payTo)
    && accepted.amount === expected.amount && accepted.maxTimeoutSeconds === expected.maxTimeoutSeconds
    && Object.keys(extra).sort().join(",") === REQUIREMENT_EXTRA_KEYS.join(",")
    && extra["name"] === expected.extra?.["name"] && extra["version"] === expected.extra?.["version"];
}

/**
 * Returns a function that creates one official SDK authorization per call, and only after two
 * checks: the retained quote matches the buyer's trusted origin and payee (and the fixed network,
 * asset, amount and confirmation policy), and the challenge asks for exactly that quote's
 * requirements and resource. A well-formed substituted payee, origin, order or amount is refused
 * before the signer runs. The caller must durably journal and reuse the returned header.
 */
export function createSdkAuthorizationFactory(
  client: x402Client,
  trusted: TrustedPaymentTerms,
): (challenge: PaymentRequired, quote: PaymentQuote) => Promise<string> {
  let origin: URL;
  try {
    origin = new URL(trusted.origin);
  } catch {
    throw new SafeError("invalid_config", "the trusted buyer payment terms are invalid");
  }
  if (!["http:", "https:"].includes(origin.protocol) || trusted.origin !== origin.origin || !address(trusted.payTo)) {
    throw new SafeError("invalid_config", "the trusted buyer payment terms are invalid");
  }
  return async (challenge, quote) => {
    try {
      validateQuotePolicy(quote, { mode: "base-sepolia", origin: trusted.origin, payTo: trusted.payTo });
      if (!payableNow(quote)) rejected();
      if (challenge.x402Version !== 2 || challenge.resource?.url !== quote.resourceUrl || !Array.isArray(challenge.accepts)
          || challenge.accepts.length !== 1 || !sameRequirements(challenge.accepts[0]!, requirementsFor(quote))) rejected();
      return encodePaymentSignatureHeader(await client.createPaymentPayload(challenge));
    } catch { rejected(); }
  };
}
