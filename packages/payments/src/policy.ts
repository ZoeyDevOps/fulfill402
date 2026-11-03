import { createHash, randomBytes } from "node:crypto";
import {
  decodePaymentRequiredHeader, decodePaymentSignatureHeader, encodePaymentRequiredHeader,
  encodePaymentResponseHeader, encodePaymentSignatureHeader,
} from "@x402/core/http";
import type { PaymentPayload, PaymentRequired, PaymentRequirements } from "@x402/core/types";
import { BASE_SEPOLIA_NETWORK, SafeError, type OrderInput, type PaymentMode, type PaymentQuote } from "@fulfill402/contracts";
import type { Authorization, AuthorizationBinding, SettlementOutcome } from "./types.ts";
import { canonicalJson } from "@fulfill402/report";

export const DEFAULT_ASSET = "0x036cbd53842c5426634e7929541ec2318f3dcf7e";
export const DEFAULT_AMOUNT = "10000";
export const SIMULATED_PAYER = `0x${"2".repeat(40)}`;
export const SIMULATED_PAYEE = `0x${"1".repeat(40)}`;
const UINT = /^(0|[1-9][0-9]{0,77})$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const NONCE = /^0x[0-9a-fA-F]{64}$/;

function rejected(): never { throw new SafeError("payment_policy_rejected", "payment terms do not match the fixed policy"); }
function amount(value: unknown): value is string {
  return typeof value === "string" && UINT.test(value) && BigInt(value) < 2n ** 256n;
}
function record(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }

export interface QuotePolicy {
  mode: PaymentMode;
  origin: string;
  network?: string;
  asset?: string;
  payTo?: string;
  amountAtomic?: string;
  confirmationDepth?: number;
}

/** Policy is independent of a challenge. No changed challenge may silently change its price. */
export function validateQuotePolicy(quote: PaymentQuote, policy: QuotePolicy): void {
  let resource: URL;
  let origin: URL;
  try { resource = new URL(quote.resourceUrl); origin = new URL(policy.origin); } catch { rejected(); }
  if (resource!.origin !== origin!.origin || resource!.username || resource!.password || resource!.search || resource!.hash ||
      !/^\/api\/orders\/[0-9a-f-]{36}\/purchase$/.test(resource!.pathname) ||
      !["http:", "https:"].includes(resource!.protocol) || quote.mode !== policy.mode ||
      quote.network !== (policy.network ?? BASE_SEPOLIA_NETWORK) || quote.scheme !== "exact" ||
      !ADDRESS.test(quote.asset) || quote.asset.toLowerCase() !== (policy.asset ?? DEFAULT_ASSET).toLowerCase() ||
      !ADDRESS.test(quote.payTo) || quote.payTo.toLowerCase() !== (policy.payTo ?? SIMULATED_PAYEE).toLowerCase() ||
      !amount(quote.amountAtomic) || quote.amountAtomic !== (policy.amountAtomic ?? DEFAULT_AMOUNT) ||
      quote.confirmationDepth !== (policy.confirmationDepth ?? 2) ||
      !Number.isFinite(Date.parse(quote.quoteExpiresAt)) || Date.parse(quote.quoteExpiresAt) <= Date.now()) rejected();
}

export function createQuote(resourceUrl: string, mode: PaymentMode = "simulated", nowMs = Date.now()): PaymentQuote {
  return { mode, network: BASE_SEPOLIA_NETWORK, asset: DEFAULT_ASSET, payTo: SIMULATED_PAYEE,
    amountAtomic: DEFAULT_AMOUNT, scheme: "exact", resourceUrl,
    quoteExpiresAt: new Date(nowMs + 300_000).toISOString(), confirmationDepth: 2 };
}

export function hashOrderInput(input: OrderInput): string {
  return createHash("sha256").update(canonicalJson({ jobType: input.jobType, datasetVersion: input.datasetVersion, fixtureHash: input.fixtureHash })).digest("hex");
}

export function requirementsFor(quote: PaymentQuote): PaymentRequirements {
  return { scheme: "exact", network: quote.network as `${string}:${string}`, asset: quote.asset, amount: quote.amountAtomic,
    payTo: quote.payTo, maxTimeoutSeconds: 120,
    extra: { name: "USDC", version: "2", ...(quote.mode === "simulated" ? { simulation: true } : {}) } };
}

export function createChallenge(quote: PaymentQuote): PaymentRequired {
  return { x402Version: 2, error: quote.mode === "simulated" ? "SIMULATED PAYMENTS" : "Payment required",
    resource: { url: quote.resourceUrl, description: "csv-report-v1", mimeType: "application/json" }, accepts: [requirementsFor(quote)] };
}
export function encodeChallenge(challenge: PaymentRequired): string { return encodePaymentRequiredHeader(challenge); }
export function decodeChallenge(header: string): PaymentRequired {
  if (header.length > 16_384) rejected();
  try { return decodePaymentRequiredHeader(header); } catch { return rejected(); }
}

/** Decode only structurally valid exact EIP-3009-shaped fields before any lookup or SDK call. */
export function decodeAuthorization(header: string, quote: PaymentQuote, expectedPayer: string): Authorization {
  if (header.length > 16_384 || !ADDRESS.test(expectedPayer)) rejected();
  let payload: PaymentPayload;
  try { payload = decodePaymentSignatureHeader(header); } catch { rejected(); }
  if (!record(payload!) || payload!.x402Version !== 2 || !record(payload!.accepted) || !record(payload!.payload)) rejected();
  const accepted = payload!.accepted;
  const body = payload!.payload;
  const auth = body["authorization"];
  const simulated = quote.mode === "simulated";
  if (!record(auth) || !record(accepted.extra) || (body["simulation"] === true) !== simulated ||
      (accepted.extra["simulation"] === true) !== simulated ||
      accepted.network !== quote.network || accepted.scheme !== quote.scheme || accepted.amount !== quote.amountAtomic ||
      typeof accepted.asset !== "string" || accepted.asset.toLowerCase() !== quote.asset ||
      typeof accepted.payTo !== "string" || accepted.payTo.toLowerCase() !== quote.payTo || accepted.maxTimeoutSeconds !== 120 ||
      accepted.extra["name"] !== "USDC" || accepted.extra["version"] !== "2" ||
      !payload!.resource || payload!.resource.url !== quote.resourceUrl ||
      typeof auth["from"] !== "string" || !ADDRESS.test(auth["from"]) || auth["from"].toLowerCase() !== expectedPayer.toLowerCase() ||
      typeof auth["to"] !== "string" || !ADDRESS.test(auth["to"]) || auth["to"].toLowerCase() !== quote.payTo ||
      !amount(auth["value"]) || auth["value"] !== quote.amountAtomic || !amount(auth["validAfter"]) || !amount(auth["validBefore"]) ||
      BigInt(auth["validBefore"]) <= BigInt(auth["validAfter"]) || typeof auth["nonce"] !== "string" || !NONCE.test(auth["nonce"]) ||
      !Number.isFinite(Date.parse(quote.quoteExpiresAt)) ||
      BigInt(auth["validBefore"]) > BigInt(Math.floor(Date.parse(quote.quoteExpiresAt) / 1000))) rejected();
  if (simulated ? body["signature"] !== undefined : typeof body["signature"] !== "string" || !/^0x(?:[0-9a-fA-F]{128}|[0-9a-fA-F]{130})$/.test(body["signature"])) rejected();
  const digest = createHash("sha256").update(JSON.stringify([
    quote.mode, quote.network, quote.asset, auth["from"].toLowerCase(), auth["to"].toLowerCase(), auth["value"],
    auth["validAfter"], auth["validBefore"], auth["nonce"].toLowerCase(), typeof body["signature"] === "string" ? body["signature"].toLowerCase() : "simulated",
  ])).digest("hex");
  return { mode: quote.mode, network: quote.network, asset: quote.asset, payer: auth["from"].toLowerCase(),
    nonce: auth["nonce"].toLowerCase(), digest, validAfter: auth["validAfter"], validBefore: auth["validBefore"], payload: payload! };
}

export function authorizationIdentity(auth: AuthorizationBinding): string {
  return [auth.mode, auth.network, auth.asset, auth.payer, auth["nonce"]].join(":");
}

/** New verification only. Existing binding lookup must remain possible after expiry. */
export function authorizationWindowValid(auth: AuthorizationBinding, quote: PaymentQuote, nowMs = Date.now()): boolean {
  try {
    const now = BigInt(Math.floor(nowMs / 1000));
    const expiry = Math.floor(Date.parse(quote.quoteExpiresAt) / 1000);
    return Number.isSafeInteger(expiry) && expiry > Number(now) &&
      BigInt(auth.validAfter) <= now && BigInt(auth.validBefore) > now &&
      BigInt(auth.validBefore) <= now + 120n && BigInt(auth.validBefore) <= BigInt(expiry);
  } catch { return false; }
}

/** Explicit synthetic identity: no key, cryptographic verification or chain transaction is implied. */
export function createSimulatedAuthorization(quote: PaymentQuote, payer = SIMULATED_PAYER): string {
  let origin: string;
  try { origin = new URL(quote.resourceUrl).origin; } catch { return rejected(); }
  validateQuotePolicy(quote, { mode: "simulated", origin });
  if (!ADDRESS.test(payer)) rejected();
  const now = Math.floor(Date.now() / 1000);
  const validBefore = Math.min(now + 120, Math.floor(Date.parse(quote.quoteExpiresAt) / 1000));
  if (validBefore <= now) rejected();
  return encodePaymentSignatureHeader({ x402Version: 2, accepted: requirementsFor(quote),
    resource: { url: quote.resourceUrl, description: "csv-report-v1", mimeType: "application/json" },
    payload: { simulation: true, authorization: { from: payer.toLowerCase(), to: quote.payTo, value: quote.amountAtomic,
      validAfter: "0", validBefore: String(validBefore), nonce: `0x${randomBytes(32).toString("hex")}` } } });
}

export function encodeReceipt(outcome: SettlementOutcome, quote: PaymentQuote, payer: string): string {
  if (outcome.state !== "settled") throw new SafeError("settlement_unresolved", "settlement is unresolved");
  return encodePaymentResponseHeader({ success: true, network: quote.network as `${string}:${string}`, payer,
    transaction: outcome.simulatedReceiptId ?? outcome.txHash ?? "", ...(quote.mode === "simulated" ? { extensions: { simulated: true } } : {}) });
}
