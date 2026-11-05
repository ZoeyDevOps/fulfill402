import { sqlState } from "@fulfill402/db";
import { collectChainEvidence, DEFAULT_EVIDENCE_LIMITS, type ChainReader, type EvidenceLimits, type SettlementOutcome } from "@fulfill402/payments";
import { bindingOf, quoteOf, type OrderRow, type PurchaseService } from "./purchase.ts";

export interface ReconcileOutcome { paymentId: string; orderId: string; outcome: string }

export interface ReconcilerOptions {
  /** Admission goes through the service's own transaction; the reconciler never writes payment or order state itself. */
  service: PurchaseService;
  /** Chain evidence for real payments. Without it a real payment stays open (`chain_reader_unavailable`). */
  chain?: ChainReader;
  limits?: EvidenceLimits;
  /** Most payments examined per pass. */
  batch?: number;
  intervalMs?: number;
  /** Delay before a payment is examined again: baseMs doubled per earlier check, capped at maxMs. */
  backoff?: { baseMs: number; maxMs: number };
  onError?(error: unknown): void;
}

export const DEFAULT_RECONCILER = { batch: 20, intervalMs: 5000, backoff: { baseMs: 1000, maxMs: 60_000 } } as const;

interface DuePayment { payment_id: string; order_id: string; scan_cursor: string | null; candidate_tx_hash: string | null }

/**
 * Settlement reconciler (docs/04, ADR-047 to ADR-049). A pass takes at most `batch` payments whose
 * outcome is open (SUBMITTING or UNRESOLVED) and that are due by their persisted schedule, least
 * recently scheduled first; a payment never examined is due from its creation. Simulated payments
 * are checked against the separate simulator journal; real payments against bounded RPC reads
 * from the persisted scan cursor. Only positive evidence admits an order, through the same
 * admission transaction as a live purchase. Every other outcome, including an RPC failure, leaves
 * the payment as it was and moves it back by a bounded backoff, so twenty payments that never
 * resolve cannot hold every pass (D3).
 */
export class Reconciler {
  readonly #service: PurchaseService;
  readonly #chain: ChainReader | undefined;
  readonly #limits: EvidenceLimits;
  readonly #batch: number;
  readonly #intervalMs: number;
  readonly #backoff: { baseMs: number; maxMs: number };
  readonly #onError: (error: unknown) => void;
  #timer: NodeJS.Timeout | undefined;
  #running: Promise<unknown> | undefined;

  constructor(options: ReconcilerOptions) {
    this.#service = options.service;
    this.#chain = options.chain;
    this.#limits = options.limits ?? DEFAULT_EVIDENCE_LIMITS;
    this.#batch = options.batch ?? DEFAULT_RECONCILER.batch;
    this.#intervalMs = options.intervalMs ?? DEFAULT_RECONCILER.intervalMs;
    this.#backoff = options.backoff ?? DEFAULT_RECONCILER.backoff;
    this.#onError = options.onError ?? (() => undefined);
  }

  async pass(): Promise<ReconcileOutcome[]> {
    const { rows } = await this.#service.pool.query<DuePayment>(
      `SELECT p.id AS payment_id, p.order_id, r.scan_cursor::text, r.candidate_tx_hash
       FROM app.payments p LEFT JOIN app.payment_reconciliation r ON r.payment_id = p.id
       WHERE p.state IN ('SUBMITTING', 'UNRESOLVED') AND (r.next_check_at IS NULL OR r.next_check_at <= clock_timestamp())
       ORDER BY COALESCE(r.next_check_at, p.created_at), p.id LIMIT $1`,
      [this.#batch],
    );
    const outcomes: ReconcileOutcome[] = [];
    for (const due of rows) {
      let outcome: string;
      try {
        outcome = await this.#examine(due);
      } catch (error) {
        this.#onError(error);
        outcome = "reconcile_failed";
        // A failed examination is rescheduled like any other outcome; otherwise it keeps its place at the head of every pass.
        await this.#record(due.payment_id, outcome, {}).catch((recordError: unknown) => this.#onError(recordError));
      }
      outcomes.push({ paymentId: due.payment_id, orderId: due.order_id, outcome });
    }
    return outcomes;
  }

  async #examine(due: DuePayment): Promise<string> {
    const row = await this.#service.load(due.order_id, true);
    if (row.payment_id !== due.payment_id || !["SUBMITTING", "UNRESOLVED"].includes(row.payment_state ?? "")) return "already_resolved";
    if (row.mode === "simulated") {
      let outcome: SettlementOutcome;
      try {
        outcome = await this.#service.adapter.reconcile(bindingOf(row), quoteOf(row));
      } catch {
        outcome = { state: "unresolved", code: "evidence_unavailable" };
      }
      return this.#settle(row, outcome, {});
    }
    if (!this.#chain || row.scan_from_block === null) return this.#schedule(row, "chain_reader_unavailable", {});
    const evidence = await collectChainEvidence(this.#chain, {
      binding: bindingOf(row),
      quote: quoteOf(row),
      scanFromBlock: BigInt(row.scan_from_block),
      ...(due.scan_cursor === null ? {} : { resumeFrom: BigInt(due.scan_cursor) }),
      ...(due.candidate_tx_hash === null ? {} : { candidateTxHash: due.candidate_tx_hash }),
      ...(row.tx_hash ? { txHash: row.tx_hash } : {}),
      limits: this.#limits,
    });
    const progress = { resumeFrom: evidence.resumeFrom, candidateTxHash: evidence.candidateTxHash };
    if (evidence.state !== "confirmed") return this.#schedule(row, evidence.code, progress);
    return this.#settle(row, { state: "settled", txHash: evidence.transfer.txHash, receiptBlockHash: evidence.transfer.blockHash }, progress);
  }

  async #settle(row: OrderRow, outcome: SettlementOutcome, progress: Progress): Promise<string> {
    if (outcome.state !== "settled") return this.#schedule(row, outcome.code, progress);
    try {
      await this.#service.admit(row, outcome, true);
    } catch (error) {
      // payments_credited_transaction: this transfer already funds another order; it can never fund this one too.
      if (sqlState(error) === "23505") return this.#schedule(row, "transaction_already_credited", progress);
      // Any other admission failure keeps the evidence already found and backs the payment off like an open outcome.
      this.#onError(error);
      return this.#schedule(row, "admission_failed", progress);
    }
    await this.#record(row.payment_id, "admitted", progress);
    return "admitted";
  }

  async #schedule(row: OrderRow, code: string, progress: Progress): Promise<string> {
    await this.#record(row.payment_id, code, progress);
    return code;
  }

  /** One short statement: the schedule moves back, the cursor only forward, a found candidate is kept. */
  async #record(paymentId: string | null, code: string, progress: Progress): Promise<void> {
    await this.#service.pool.query(
      `INSERT INTO app.payment_reconciliation AS r (payment_id, checks, next_check_at, last_outcome, scan_cursor, candidate_tx_hash)
       VALUES ($1, 1, clock_timestamp() + make_interval(secs => $2::float8 / 1000), $4, $5, $6)
       ON CONFLICT (payment_id) DO UPDATE SET
         checks = r.checks + 1,
         next_check_at = clock_timestamp() + make_interval(secs => LEAST($3::float8, $2::float8 * power(2, LEAST(r.checks, 30))) / 1000),
         last_outcome = EXCLUDED.last_outcome,
         scan_cursor = GREATEST(r.scan_cursor, EXCLUDED.scan_cursor),
         candidate_tx_hash = COALESCE(r.candidate_tx_hash, EXCLUDED.candidate_tx_hash),
         updated_at = clock_timestamp()`,
      [paymentId, this.#backoff.baseMs, this.#backoff.maxMs, code,
        progress.resumeFrom === undefined ? null : progress.resumeFrom.toString(), progress.candidateTxHash ?? null],
    );
  }

  /** The startup pass runs at once; later passes follow the interval and never overlap. */
  start(): void {
    if (this.#timer) return;
    const pass = (): void => {
      if (this.#running) return;
      this.#running = this.pass().catch(error => this.#onError(error)).finally(() => { this.#running = undefined; });
    };
    pass();
    this.#timer = setInterval(pass, this.#intervalMs);
    this.#timer.unref();
  }

  async stop(): Promise<void> {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
    await this.#running;
  }
}

interface Progress { resumeFrom?: bigint | undefined; candidateTxHash?: string | undefined }
