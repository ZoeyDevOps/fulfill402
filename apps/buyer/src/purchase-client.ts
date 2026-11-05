import { randomUUID } from "node:crypto";
import {
  DATASET_SHA256, DATASET_VERSION, idempotencyKeySchema, JOB_TYPE, orderStatusSchema,
  parseBuyerApiBaseUrl, PUBLIC_ERROR_CODES, SafeError, type OrderInput, type OrderStatus, type PaymentQuote, type PublicErrorCode,
} from "@fulfill402/contracts";
import {
  authorizationWindowValid, createSimulatedAuthorization, decodeAuthorization, decodeChallenge, hashOrderInput,
  requirementsFor, SIMULATED_PAYER, validateQuotePolicy,
} from "@fulfill402/payments";
import {
  initializeBuyerJournal, publishAuthorization, publishDispatch, publishIntent, publishOrder,
  publishStatus, readBuyerJournal, type BuyerJournal,
} from "./journal.ts";
import { acquireLease, BuyerBusyError, LeaseLostError, RENEW_MS } from "./state.ts";

export interface PurchaseOptions {
  stateDir: string;
  apiBaseUrl: string;
  /** Canonical public resource origin; may differ from the trusted internal Compose transport. */
  publicOrigin?: string;
  token: string;
  runId: string;
  idempotencyKey?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  /** The default is explicitly synthetic. No automatic paying-fetch wrapper is used. */
  prepareAuthorization?: (quote: PaymentQuote) => string | Promise<string>;
  /**
   * F2 (M4, lab controls only): claim the operator's armed duplicate_purchase once, then send the
   * one journaled authorization twice at the same time. Never creates a second authorization.
   */
  duplicate?: boolean;
}

export interface PurchaseResult {
  state: "admitted" | "pending" | "unresolved";
  orderId: string;
  paymentState: string | null;
  executionState: string;
  recovered: boolean;
  /** F2 only: what each concurrent copy observed. */
  copies?: { orderId: string; paymentState: string | null; executionState: string }[];
}

type ReadyJournal = BuyerJournal & { order: OrderStatus };
const RESPONSE_BYTES = 64 * 1024;

function policyRejected(): never {
  throw new SafeError("payment_policy_rejected", "the response does not match the retained order and fixed payment policy");
}
function retainedUncertain(): never {
  throw new SafeError("settlement_unresolved", "the request outcome could not be recovered; retained state must be reused without a new authorization");
}
function preserveOwnershipError(error: unknown): void {
  if (error instanceof BuyerBusyError || error instanceof LeaseLostError) throw error;
}

async function responseJson(response: Response): Promise<unknown> {
  if (!response.body) policyRejected();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > RESPONSE_BYTES) { await reader.cancel(); policyRejected(); }
      chunks.push(part.value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch { return policyRejected(); }
  finally { reader.releaseLock(); }
}

function rejectedResponse(value: unknown): never {
  const raw = value !== null && typeof value === "object" ? (value as Record<string, unknown>)["error"] : undefined;
  const code = typeof raw === "string" && (PUBLIC_ERROR_CODES as readonly string[]).includes(raw) ? raw as PublicErrorCode : "invalid_request";
  throw new SafeError(code, "the request was rejected; the retained buyer journal was kept unchanged");
}

function reference(url: string, origin: string, expectedPath: string): void {
  let parsed: URL;
  try { parsed = new URL(url); } catch { policyRejected(); }
  if (parsed!.origin !== origin || parsed!.pathname !== expectedPath || parsed!.username || parsed!.password || parsed!.search || parsed!.hash) policyRejected();
}

function statusOf(value: unknown, input: OrderInput, origin: string, prior?: OrderStatus): OrderStatus {
  const parsed = orderStatusSchema.safeParse(value);
  if (!parsed.success) policyRejected();
  const current = parsed.data;
  if (current.runId !== input.runId || current.mode !== "simulated" || current.quote.mode !== current.mode || current.inputHash !== hashOrderInput(input)) policyRejected();
  const path = `/api/orders/${current.orderId}`;
  reference(current.purchaseUrl, origin, `${path}/purchase`);
  reference(current.statusUrl, origin, path);
  reference(current.resultUrl, origin, `${path}/result`);
  if (current.quote.resourceUrl !== current.purchaseUrl) policyRejected();
  if (prior && (current.orderId !== prior.orderId || JSON.stringify(current.quote) !== JSON.stringify(prior.quote))) policyRejected();
  // A response cannot describe paid admission while also denying confirmed payment.
  if (["QUEUED", "RUNNING", "RETRYING", "COMPLETED", "FAILED"].includes(current.executionState) && current.paymentState !== "SETTLED") policyRejected();
  return current;
}

function challengeOf(header: string | null, quote: PaymentQuote, origin: string): void {
  if (!header) policyRejected();
  validateQuotePolicy(quote, { mode: "simulated", origin });
  const challenge = decodeChallenge(header!);
  const expected = requirementsFor(quote);
  if (challenge.x402Version !== 2 || challenge.resource?.url !== quote.resourceUrl || !Array.isArray(challenge.accepts)
    || challenge.accepts.length !== 1) policyRejected();
  const accepted = challenge.accepts[0];
  if (!accepted || accepted.scheme !== expected.scheme || accepted.network !== expected.network || accepted.asset !== expected.asset
    || accepted.payTo !== expected.payTo || accepted.amount !== expected.amount || accepted.maxTimeoutSeconds !== expected.maxTimeoutSeconds
    || accepted.extra?.["name"] !== "USDC" || accepted.extra?.["version"] !== "2" || accepted.extra?.["simulation"] !== true) policyRejected();
}

/**
 * One invocation does bounded work and returns pending when the outcome needs another read. The
 * immutable journal supplies the same key and authorization after any restart or lost response.
 * Local ownership checks cannot cancel an already in-flight effect; server binding is authoritative.
 */
export async function purchase(options: PurchaseOptions): Promise<PurchaseResult> {
  const apiOrigin = parseBuyerApiBaseUrl(options.apiBaseUrl);
  const publicOrigin = parseBuyerApiBaseUrl(options.publicOrigin ?? apiOrigin);
  const timeoutMs = options.timeoutMs ?? 5000;
  if (!/^f402_buyer_[0-9a-f]{64}$/.test(options.token) || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 5000) {
    throw new SafeError("invalid_config", "buyer credentials or request timeout are invalid");
  }
  const input: OrderInput = { runId: options.runId, jobType: JOB_TYPE, datasetVersion: DATASET_VERSION, fixtureHash: DATASET_SHA256 };
  initializeBuyerJournal(options.stateDir);
  const lease = acquireLease(options.stateDir, "cli");
  let lost = false;
  const renewal = setInterval(() => { try { lease.renew(); } catch { lost = true; } }, RENEW_MS);
  renewal.unref();
  const assertHeld = () => { if (lost) throw new LeaseLostError(); lease.assertHeld(); };
  const fetcher = options.fetch ?? fetch;
  const make = options.prepareAuthorization ?? createSimulatedAuthorization;
  let recovered = false;

  const request = async (path: string, method: "GET" | "POST", header?: string): Promise<Response> => {
    assertHeld();
    return fetcher(`${apiOrigin}${path}`, {
      method, redirect: "error", signal: AbortSignal.timeout(timeoutMs),
      headers: { Authorization: `Bearer ${options.token}`, ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
        ...(path === "/api/orders" ? { "Idempotency-Key": retained!.intent.idempotencyKey } : {}),
        ...(header ? { "PAYMENT-SIGNATURE": header } : {}) },
      ...(method === "POST" ? { body: JSON.stringify(input) } : {}),
    });
  };
  let retained: BuyerJournal | undefined;

  try {
    retained = readBuyerJournal(options.stateDir, options.runId);
    recovered = retained !== undefined;
    if (!retained) {
      const key = options.idempotencyKey ?? randomUUID();
      if (!idempotencyKeySchema.safeParse(key).success) throw new SafeError("invalid_request", "the idempotency key is invalid");
      retained = { intent: publishIntent(options.stateDir, { input, inputHash: hashOrderInput(input), idempotencyKey: key }, lease), dispatched: false };
    }
    if (retained.intent.inputHash !== hashOrderInput(input) || JSON.stringify(retained.intent.input) !== JSON.stringify(input)
      || (options.idempotencyKey !== undefined && options.idempotencyKey !== retained.intent.idempotencyKey)) {
      throw new SafeError("idempotency_conflict", "the retained buyer intent differs from this request");
    }
    if (!retained.order) {
      let created: Response;
      try { created = await request("/api/orders", "POST"); } catch (error) { preserveOwnershipError(error); return retainedUncertain(); }
      const body = await responseJson(created);
      if (created.status !== 200 && created.status !== 201) rejectedResponse(body);
      const found = statusOf(body, input, publicOrigin);
      retained.order = publishOrder(options.stateDir, retained.intent, found, lease);
    }
    const ready = retained as ReadyJournal;
    const path = `/api/orders/${ready.order.orderId}`;
    const finish = (current: OrderStatus): PurchaseResult => {
      publishStatus(options.stateDir, ready, current, lease);
      if (current.paymentState === "REJECTED" || current.executionState === "PAYMENT_REJECTED") {
        throw new SafeError("payment_policy_rejected", "the retained payment was rejected; no replacement authorization was created");
      }
      if (current.executionState === "EXPIRED") throw new SafeError("quote_expired", "the retained quote expired; no replacement authorization was created");
      return { state: current.paymentState === "SETTLED" ? "admitted" : "pending", orderId: current.orderId,
        paymentState: current.paymentState, executionState: current.executionState, recovered };
    };
    const uncertain = (): PurchaseResult => ({ state: "unresolved", orderId: ready.order.orderId,
      paymentState: ready.status?.paymentState ?? ready.order.paymentState, executionState: ready.status?.executionState ?? ready.order.executionState, recovered: true });
    const recover = async (): Promise<PurchaseResult> => {
      recovered = true;
      let response: Response;
      try { response = await request(path, "GET"); } catch (error) { preserveOwnershipError(error); return uncertain(); }
      if (response.status >= 500) return uncertain();
      const body = await responseJson(response);
      if (response.status !== 200 && response.status !== 202) rejectedResponse(body);
      return finish(statusOf(body, input, publicOrigin, ready.order));
    };

    /** Sends the journaled authorization, the only one this intent ever has, and reads the answer. */
    const submit = async (header: string): Promise<PurchaseResult> => {
      let paid: Response;
      try { paid = await request(`${path}/purchase`, "POST", header); } catch (error) { preserveOwnershipError(error); return await recover(); }
      if (paid.status >= 500 || paid.status === 402) return await recover();
      const body = await responseJson(paid);
      if (paid.status !== 200 && paid.status !== 202) rejectedResponse(body);
      return finish(statusOf(body, input, publicOrigin, ready.order));
    };

    let observed: Response;
    try { observed = await request(path, "GET"); } catch (error) { preserveOwnershipError(error); return uncertain(); }
    if (observed.status >= 500) return uncertain();
    const observedBody = await responseJson(observed);
    if (observed.status !== 200 && observed.status !== 202) rejectedResponse(observedBody);
    const current = statusOf(observedBody, input, publicOrigin, ready.order);
    // A submission the server bound but never settled (its API process stopped in between) resumes only
    // when the identical journaled authorization is sent again (docs/03); a new one is never created.
    if (current.paymentState === "SUBMITTING" && ready.dispatched && ready.authorization
      && authorizationWindowValid(decodeAuthorization(ready.authorization, ready.order.quote, SIMULATED_PAYER), ready.order.quote)) {
      return await submit(ready.authorization);
    }
    if (current.paymentState !== null || current.executionState !== "AWAITING_PAYMENT") return finish(current);

    if (!ready.authorization) {
      // The challenge is checked before the factory can create an authorization.
      let challenged: Response;
      try { challenged = await request(`${path}/purchase`, "POST"); } catch (error) { preserveOwnershipError(error); return await recover(); }
      if (challenged.status !== 402) {
        if (challenged.status >= 500) return await recover();
        const body = await responseJson(challenged);
        if (challenged.status !== 200 && challenged.status !== 202) rejectedResponse(body);
        return finish(statusOf(body, input, publicOrigin, ready.order));
      }
      challengeOf(challenged.headers.get("PAYMENT-REQUIRED"), ready.order.quote, publicOrigin);
      assertHeld();
      const prepared = await make(ready.order.quote);
      assertHeld();
      const checked = decodeAuthorization(prepared, ready.order.quote, SIMULATED_PAYER);
      if (!authorizationWindowValid(checked, ready.order.quote)) policyRejected();
      ready.authorization = publishAuthorization(options.stateDir, ready, prepared, lease);
    }
    const retainedBinding = decodeAuthorization(ready.authorization, ready.order.quote, SIMULATED_PAYER);
    if (!authorizationWindowValid(retainedBinding, ready.order.quote)) {
      throw new SafeError("settlement_unresolved", "the retained authorization cannot be submitted safely; recover the same order without creating a replacement");
    }
    if (options.duplicate) {
      // The claim is one-shot on the server: without an armed control nothing is sent at all.
      assertHeld();
      const claim = await fetcher(`${apiOrigin}/api/lab/runs/${options.runId}/commands/duplicate-purchase/claim`, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(timeoutMs), body: "{}",
        headers: { Authorization: `Bearer ${options.token}`, "Content-Type": "application/json" } });
      await claim.body?.cancel();
      if (claim.status !== 202) throw new SafeError("invalid_request", "no duplicate submission is armed for this run");
    }
    // This marker is durable before submission: it means a request may have reached the server.
    publishDispatch(options.stateDir, ready, lease);
    ready.dispatched = true;
    if (options.duplicate) {
      const header = ready.authorization;
      const both = await Promise.all([submit(header), submit(header)]);
      return { ...both[0], copies: both.map(copy => ({ orderId: copy.orderId, paymentState: copy.paymentState, executionState: copy.executionState })) };
    }
    return await submit(ready.authorization);
  } catch (error) {
    if (error instanceof SafeError || error instanceof BuyerBusyError || error instanceof LeaseLostError) throw error;
    throw new SafeError("settlement_unresolved", "the purchase could not finish; retained buyer state must be reused");
  } finally {
    clearInterval(renewal);
    lease.release();
  }
}
