import { randomUUID } from "node:crypto";
import type pg from "pg";
import { DATASET_SHA256, SafeError, type OrderInput, type OrderStatus, type PaymentQuote } from "@fulfill402/contracts";
import { sqlState, withRunTransaction } from "@fulfill402/db";
import {
  createQuote, encodeChallenge, encodeReceipt, hashOrderInput, SIMULATED_PAYER,
  type Authorization, type AuthorizationBinding, type PaymentAdapter, type SettlementOutcome,
} from "@fulfill402/payments";
import { LOCAL_BUYER_ID } from "./auth.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY = /^[A-Za-z0-9_-]{16,128}$/;

export interface PurchaseHooks {
  /** Runs after binding commits, outside the transaction, before settlement dispatch. */
  afterBinding?(): Promise<void>;
  /** Synchronous test cutpoint: throwing rolls back every admission change and its events. */
  beforeAdmissionCommit?(): void;
  /** Test cutpoint: a resend found an abandoned dispatch and is about to claim its resumption. */
  beforeResumeClaim?(): Promise<void>;
}

export interface PurchaseOptions {
  pool: pg.Pool;
  adapter: PaymentAdapter;
  publicOrigin: string;
  buyerId?: string;
  expectedPayer?: string;
  hooks?: PurchaseHooks;
}

export interface OrderRow extends pg.QueryResultRow {
  id: string; run_id: string; buyer_id: string; input_hash: string; state: string; run_state: string;
  mode: "simulated" | "base-sepolia";
  intent_id: string; network: string; asset: string; pay_to: string; amount_atomic: string;
  scheme: "exact"; resource_url: string; quote_expires_at: Date; confirmation_depth: number;
  payment_id: string | null; payment_state: string | null; payer: string | null; nonce: string | null;
  authorization_digest: string | null; valid_after: string | null; valid_before: string | null;
  simulated_receipt_id: string | null; tx_hash: string | null; receipt_block_hash: string | null;
  dispatch_started_at: Date | null; scan_from_block: string | null;
}

const SELECT_ORDER = `SELECT o.id, o.run_id, o.buyer_id, o.input_hash, o.state, r.state AS run_state, r.payment_mode AS mode,
  i.id AS intent_id, i.network, i.asset, i.pay_to, i.amount_atomic::text, i.scheme, i.resource_url,
  i.quote_expires_at, i.confirmation_depth, p.id AS payment_id, p.state AS payment_state,
  p.payer, p.nonce, p.authorization_digest, p.valid_after::text, p.valid_before::text,
  p.simulated_receipt_id, p.tx_hash, p.receipt_block_hash, p.dispatch_started_at, p.scan_from_block::text
  FROM app.orders o JOIN app.demo_runs r ON r.id = o.run_id
  JOIN app.payment_intents i ON i.order_id = o.id LEFT JOIN app.payments p ON p.order_id = o.id`;

export function quoteOf(row: OrderRow): PaymentQuote {
  return {
    mode: row.mode, network: row.network, asset: row.asset, payTo: row.pay_to, amountAtomic: row.amount_atomic,
    scheme: row.scheme, resourceUrl: row.resource_url, quoteExpiresAt: row.quote_expires_at.toISOString(),
    confirmationDepth: row.confirmation_depth,
  };
}

export function bindingOf(row: OrderRow): AuthorizationBinding {
  if (!row.payment_id || !row.payer || !row.nonce || !row.authorization_digest || row.valid_after === null || row.valid_before === null) {
    throw new SafeError("internal", "the payment binding is incomplete");
  }
  return {
    mode: row.mode, network: row.network, asset: row.asset, payer: row.payer, nonce: row.nonce,
    digest: row.authorization_digest, validAfter: row.valid_after, validBefore: row.valid_before,
  };
}

function statusOf(row: OrderRow): OrderStatus {
  const prefix = row.resource_url.slice(0, row.resource_url.lastIndexOf("/purchase"));
  return {
    orderId: row.id, runId: row.run_id, mode: row.mode, paymentState: row.payment_state,
    executionState: row.state, purchaseUrl: row.resource_url, statusUrl: prefix, resultUrl: `${prefix}/result`,
    quote: quoteOf(row), inputHash: row.input_hash,
  };
}

function sameBinding(row: OrderRow, auth: AuthorizationBinding): boolean {
  return row.mode === auth.mode && row.network === auth.network && row.asset === auth.asset
    && row.payer === auth.payer && row.nonce === auth.nonce && row.authorization_digest === auth.digest;
}

export interface PurchaseResponse { status: 200 | 202 | 402; body: OrderStatus; headers: Record<string, string> }

/** The API owns order mutations; adapters never write admission or queue state. */
export class PurchaseService {
  readonly pool: pg.Pool;
  readonly adapter: PaymentAdapter;
  readonly origin: string;
  readonly buyerId: string;
  readonly payer: string;
  readonly hooks: PurchaseHooks;
  /** Payments whose abandoned dispatch this process is resuming right now. */
  readonly #resuming = new Set<string>();
  #started: Promise<Date> | undefined;

  constructor(options: PurchaseOptions) {
    this.pool = options.pool;
    this.adapter = options.adapter;
    this.origin = options.publicOrigin;
    this.buyerId = options.buyerId ?? LOCAL_BUYER_ID;
    this.payer = options.expectedPayer ?? SIMULATED_PAYER;
    this.hooks = options.hooks ?? {};
    if (this.adapter.mode !== "simulated") throw new SafeError("unsupported_profile", "the live API supports simulated admission only");
  }

  /**
   * When this service started, by the database clock. A dispatch marked before it was started by an
   * earlier API process, which can no longer be settling it. Assumes one API process at a time, as
   * in the lab; a second live process could at worst repeat a settle call with the same authorization.
   */
  started(): Promise<Date> {
    this.#started ??= this.pool.query<{ now: Date }>("SELECT clock_timestamp() AS now").then(
      result => result.rows[0]!.now,
      error => {
        this.#started = undefined;
        throw error;
      },
    );
    return this.#started;
  }

  async load(orderId: string, operator = false): Promise<OrderRow> {
    if (!UUID.test(orderId)) throw new SafeError("not_found", "the order does not exist");
    const { rows } = await this.pool.query<OrderRow>(`${SELECT_ORDER} WHERE o.id = $1 AND ($2::boolean OR o.buyer_id = $3)`, [orderId, operator, this.buyerId]);
    if (!rows[0]) throw new SafeError("not_found", "the order does not exist");
    return rows[0];
  }

  async create(input: OrderInput, key: string): Promise<{ status: 200 | 201; body: OrderStatus }> {
    if (!KEY.test(key)) throw new SafeError("invalid_request", "a valid idempotency key is required");
    const hash = hashOrderInput(input);
    const created = await withRunTransaction(this.pool, input.runId, async tx => {
      const existing = await tx.query<{ id: string; input_hash: string }>(
        "SELECT id, input_hash FROM app.orders WHERE run_id = $1 AND buyer_id = $2 AND idempotency_key = $3 FOR UPDATE",
        [input.runId, this.buyerId, key],
      );
      if (existing.rows[0]) {
        if (existing.rows[0].input_hash !== hash) throw new SafeError("idempotency_conflict", "the idempotency key belongs to different input");
        return { orderId: existing.rows[0].id, fresh: false };
      }
      const run = await tx.query<{ state: string; fixture_hash: string }>("SELECT state, fixture_hash FROM app.demo_runs WHERE id = $1", [input.runId]);
      if (tx.paymentMode !== "simulated" || run.rows[0]?.state !== "ACTIVE") throw new SafeError("invalid_request", "an active simulated run is required");
      if (input.fixtureHash !== DATASET_SHA256 || run.rows[0].fixture_hash !== input.fixtureHash) {
        throw new SafeError("invalid_request", "the bundled fixture hash is required");
      }
      const orderId = randomUUID();
      const quote = createQuote(`${this.origin}/api/orders/${orderId}/purchase`);
      await tx.query(
        "INSERT INTO app.orders (id, run_id, buyer_id, idempotency_key, input_hash, job_type, dataset_version) VALUES ($1,$2,$3,$4,$5,$6,$7)",
        [orderId, input.runId, this.buyerId, key, hash, input.jobType, input.datasetVersion],
      );
      await tx.query(
        `INSERT INTO app.payment_intents (id, order_id, network, asset, pay_to, amount_atomic, scheme, resource_url, quote_expires_at, confirmation_depth)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [randomUUID(), orderId, quote.network, quote.asset, quote.payTo, quote.amountAtomic, quote.scheme, quote.resourceUrl, quote.quoteExpiresAt, quote.confirmationDepth],
      );
      await tx.appendEvent({ eventType: "order.intent_created", entityType: "order", entityId: orderId, actor: "api", data: { executionState: "AWAITING_PAYMENT" } });
      return { orderId, fresh: true };
    }).catch((error: unknown) => {
      // docs/05 has no run_not_found for buyers: an unknown run is invalid input, refused before payment.
      if (error instanceof SafeError && error.code === "run_not_found") throw new SafeError("invalid_request", "an active simulated run is required");
      throw error;
    });
    return { status: created.fresh ? 201 : 200, body: statusOf(await this.load(created.orderId)) };
  }

  async authorizationOrder(auth: AuthorizationBinding): Promise<{ order_id: string; authorization_digest: string } | undefined> {
    const { rows } = await this.pool.query<{ order_id: string; authorization_digest: string }>(
      "SELECT order_id, authorization_digest FROM app.payments WHERE mode=$1 AND network=$2 AND asset=$3 AND payer=$4 AND nonce=$5",
      [auth.mode, auth.network, auth.asset, auth.payer, auth.nonce],
    );
    return rows[0];
  }

  async bind(row: OrderRow, auth: Authorization): Promise<boolean> {
    try {
      return await withRunTransaction(this.pool, row.run_id, async tx => {
        await tx.query("SELECT id FROM app.orders WHERE id=$1 FOR UPDATE", [row.id]);
        const current = await tx.query<OrderRow>(`${SELECT_ORDER} WHERE o.id=$1`, [row.id]);
        const latest = current.rows[0]!;
        if (latest.payment_id) {
          if (!sameBinding(latest, auth)) throw new SafeError("payment_policy_rejected", "the order already has a different payment binding");
          return false;
        }
        if (latest.run_state !== "ACTIVE") throw new SafeError("invalid_request", "a new payment requires an active run");
        if (latest.state !== "AWAITING_PAYMENT" || latest.quote_expires_at.getTime() <= Date.now()) {
          throw new SafeError("quote_expired", "the unsubmitted quote expired");
        }
        const used = await tx.query<{ order_id: string }>(
          "SELECT order_id FROM app.payments WHERE mode=$1 AND network=$2 AND asset=$3 AND payer=$4 AND nonce=$5",
          [auth.mode, auth.network, auth.asset, auth.payer, auth.nonce],
        );
        if (used.rows[0]) throw new SafeError("authorization_bound_elsewhere", "the payment identity is already bound");
        const paymentId = randomUUID();
        await tx.query(
          `INSERT INTO app.payments (id, order_id, intent_id, mode, network, asset, payer, nonce, authorization_digest, valid_after, valid_before)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [paymentId, row.id, row.intent_id, auth.mode, auth.network, auth.asset, auth.payer, auth.nonce, auth.digest, auth.validAfter, auth.validBefore],
        );
        await tx.query("UPDATE app.orders SET state='PAYMENT_PENDING' WHERE id=$1", [row.id]);
        await tx.query("UPDATE app.payments SET state='SUBMITTING', dispatch_started_at=now() WHERE id=$1", [paymentId]);
        await tx.appendEvent({ eventType: "payment.submission_started", entityType: "payment", entityId: paymentId, actor: "api", data: { paymentState: "SUBMITTING" } });
        return true;
      });
    } catch (error) {
      if (sqlState(error) === "23505") {
        const used = await this.authorizationOrder(auth);
        if (used && used.order_id !== row.id) throw new SafeError("authorization_bound_elsewhere", "the payment identity is already bound");
        if (used?.authorization_digest === auth.digest) return false;
      }
      throw error;
    }
  }

  async unresolved(row: OrderRow): Promise<void> {
    await withRunTransaction(this.pool, row.run_id, async tx => {
      await tx.query("SELECT id FROM app.orders WHERE id=$1 FOR UPDATE", [row.id]);
      const current = await tx.query<{ id: string; state: string }>("SELECT id, state FROM app.payments WHERE order_id=$1 FOR UPDATE", [row.id]);
      if (current.rows[0]?.state !== "SUBMITTING") return;
      await tx.query("UPDATE app.payments SET state='UNRESOLVED', error_code='settlement_unresolved' WHERE id=$1", [current.rows[0].id]);
      await tx.query("UPDATE app.orders SET state='PAYMENT_UNRESOLVED' WHERE id=$1", [row.id]);
      await tx.appendEvent({ eventType: "payment.unresolved", entityType: "payment", entityId: current.rows[0].id, actor: "api", data: { paymentState: "UNRESOLVED" } });
    });
  }

  async admit(row: OrderRow, outcome: Extract<SettlementOutcome, { state: "settled" }>, recovered: boolean): Promise<void> {
    await withRunTransaction(this.pool, row.run_id, async tx => {
      await tx.query("SELECT id FROM app.orders WHERE id=$1 FOR UPDATE", [row.id]);
      const current = await tx.query<{ id: string; state: string }>("SELECT id, state FROM app.payments WHERE order_id=$1 FOR UPDATE", [row.id]);
      const payment = current.rows[0];
      if (!payment || payment.state === "SETTLED") return;
      if (!["SUBMITTING", "UNRESOLVED"].includes(payment.state)) throw new SafeError("internal", "the payment cannot be admitted");
      // Simulated evidence is a journal receipt id; real evidence is the confirmed transaction and its block (schema-checked per mode).
      await tx.query(
        "UPDATE app.payments SET state='SETTLED', simulated_receipt_id=$2, tx_hash=$3, receipt_block_hash=$4, confirmed_at=now(), error_code=NULL WHERE id=$1",
        [payment.id, outcome.simulatedReceiptId ?? null, outcome.txHash ?? null, outcome.receiptBlockHash ?? null],
      );
      await tx.query("UPDATE app.orders SET state='QUEUED' WHERE id=$1", [row.id]);
      await tx.query("INSERT INTO app.admission_outbox (id, order_id) VALUES ($1,$2) ON CONFLICT (order_id) DO NOTHING", [randomUUID(), row.id]);
      const actor = recovered ? "reconciler" : "api";
      if (row.mode === "simulated") {
        await tx.appendEvent({ eventType: "payment.simulated_settlement", entityType: "payment", entityId: payment.id, actor, data: { paymentState: "SETTLED", simulated: true } });
      } else {
        await tx.appendEvent({ eventType: "payment.chain_confirmed", entityType: "payment", entityId: payment.id, actor, data: { paymentState: "SETTLED" } });
      }
      if (recovered) await tx.appendEvent({ eventType: "payment.reconciled", entityType: "payment", entityId: payment.id, actor: "reconciler", data: { paymentState: "SETTLED" } });
      await tx.appendEvent({ eventType: "order.admitted", entityType: "order", entityId: row.id, actor: "api", data: { executionState: "QUEUED" } });
      this.hooks.beforeAdmissionCommit?.();
    });
  }

  response(row: OrderRow): PurchaseResponse {
    const headers: Record<string, string> = {};
    if (row.payment_state === "SETTLED") {
      headers["PAYMENT-RESPONSE"] = encodeReceipt({ state: "settled", ...(row.simulated_receipt_id ? { simulatedReceiptId: row.simulated_receipt_id } : {}) }, quoteOf(row), row.payer!);
    }
    return { status: row.state === "COMPLETED" ? 200 : 202, body: statusOf(row), headers };
  }

  async recover(row: OrderRow): Promise<OrderRow> {
    if (row.payment_id && ["SUBMITTING", "UNRESOLVED"].includes(row.payment_state ?? "")) {
      try {
        const outcome = await this.adapter.reconcile(bindingOf(row), quoteOf(row));
        if (outcome.state === "settled") await this.admit(row, outcome, true);
      } catch { await this.unresolved(row); }
      return this.load(row.id);
    }
    return row;
  }

  async status(orderId: string, operator = false): Promise<PurchaseResponse> {
    return this.response(await this.recover(await this.load(orderId, operator)));
  }

  /**
   * The stored canonical report of an order the caller may read: the exact bytes and hash the
   * fenced publication committed, never recomputed. A read changes nothing.
   */
  async result(orderId: string, operator = false): Promise<{ text: string; sha256: string } | { pending: OrderStatus }> {
    const row = await this.load(orderId, operator);
    if (row.state === "FAILED") throw new SafeError("execution_failed", "the paid job failed and needs manual resolution");
    if (row.state !== "COMPLETED") return { pending: statusOf(row) };
    const { rows } = await this.pool.query<{ canonical_json_text: string; sha256: string }>(
      "SELECT canonical_json_text, sha256 FROM app.results WHERE order_id=$1", [row.id]);
    if (!rows[0]) throw new SafeError("internal", "a completed order has no stored result");
    return { text: rows[0].canonical_json_text, sha256: rows[0].sha256 };
  }

  async purchase(orderId: string, input: OrderInput, header: string | undefined): Promise<PurchaseResponse> {
    const started = await this.started();
    let row = await this.load(orderId);
    if (input.runId !== row.run_id || hashOrderInput(input) !== row.input_hash) throw new SafeError("idempotency_conflict", "the purchase input differs from its immutable intent");
    const quote = quoteOf(row);
    if (!header) {
      if (row.payment_id) return this.response(await this.recover(row));
      // Recheck while holding the run lock: a concurrent paid request may have bound since load.
      const current = await withRunTransaction(this.pool, row.run_id, async tx => {
        const latest = (await tx.query<OrderRow>(`${SELECT_ORDER} WHERE o.id=$1`, [row.id])).rows[0]!;
        if (latest.payment_id) return latest;
        if (latest.run_state !== "ACTIVE") throw new SafeError("invalid_request", "a new payment requires an active run");
        if (latest.quote_expires_at.getTime() <= Date.now()) throw new SafeError("quote_expired", "the unsubmitted quote expired");
        await tx.appendEvent({ eventType: "challenge.issued", entityType: "order", entityId: row.id, actor: "api", data: { paymentState: "AWAITING_PAYMENT" } });
        return latest;
      });
      if (current.payment_id) return this.response(await this.recover(current));
      return { status: 402, body: statusOf(current), headers: { "PAYMENT-REQUIRED": encodeChallenge(this.adapter.challenge(quoteOf(current))) } };
    }
    const auth = this.adapter.decode(header, quote, this.payer);
    const used = await this.authorizationOrder(auth);
    if (used) {
      if (used.order_id !== row.id) throw new SafeError("authorization_bound_elsewhere", "the payment identity belongs to another order");
      if (used.authorization_digest !== auth.digest) throw new SafeError("payment_policy_rejected", "the payment fingerprint changed");
      const current = await this.recover(await this.load(row.id));
      // A previous API process bound this payment and stopped before any settlement was observed. Only
      // the buyer's identical journaled authorization can resume it (docs/03); it is never re-signed.
      const paymentId = current.payment_id;
      if (current.payment_state !== "SUBMITTING" || !paymentId || !current.dispatch_started_at
          || current.dispatch_started_at >= started) return this.response(current);
      await this.hooks.beforeResumeClaim?.();
      if (this.#resuming.has(paymentId)) return this.response(current);
      this.#resuming.add(paymentId);
      try {
        // Read again under the claim: another resend may have resumed and admitted it since `current` was read.
        const latest = await this.recover(await this.load(row.id));
        if (latest.payment_state !== "SUBMITTING") return this.response(latest);
        await withRunTransaction(this.pool, latest.run_id, async tx => {
          await tx.appendEvent({ eventType: "payment.submission_started", entityType: "payment", entityId: paymentId, actor: "api",
            data: { paymentState: "SUBMITTING", resumed: true } });
        });
        return this.response(await this.dispatch(latest, auth, quote));
      } finally {
        this.#resuming.delete(paymentId);
      }
    }
    if (row.payment_id) throw new SafeError("payment_policy_rejected", "the order already has a payment binding");
    if (row.run_state !== "ACTIVE") throw new SafeError("invalid_request", "a new payment requires an active run");
    if (row.quote_expires_at.getTime() <= Date.now()) throw new SafeError("quote_expired", "the unsubmitted quote expired");
    if (!(await this.adapter.verify(auth, quote))) throw new SafeError("payment_policy_rejected", "the payment does not satisfy the immutable quote");
    if (!(await this.bind(row, auth))) return this.response(await this.recover(await this.load(row.id)));
    row = await this.load(row.id);
    try {
      await this.hooks.afterBinding?.();
    } catch {
      await this.unresolved(row);
      return this.response(await this.load(row.id));
    }
    return this.response(await this.dispatch(row, auth, quote));
  }

  /** Settles the bound authorization outside any transaction, then admits it or records the outcome as unresolved. */
  async dispatch(row: OrderRow, auth: Authorization, quote: PaymentQuote): Promise<OrderRow> {
    try {
      const outcome = await this.adapter.settle(auth, quote);
      if (outcome.state === "settled") await this.admit(row, outcome, false);
      else await this.unresolved(row);
    } catch {
      await this.unresolved(row);
    }
    return this.load(row.id);
  }
}
