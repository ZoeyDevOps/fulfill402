import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { DATASET_SHA256, type OrderInput } from "@fulfill402/contracts";
import {
  checkSchemaCompatibility, connectClient, createPool, createRun, installQueue, loadMigrations, openReportQueue, provisionDatabase,
  readEvents, runMigrations, RUNTIME_TABLE_PRIVILEGES, setupDatabase, withRunTransaction, type ReportQueue,
} from "@fulfill402/db";
import { createMigratedTestDatabase, createTestDatabase, waitFor, type TestDatabase } from "@fulfill402/db/testing";
import {
  AUTHORIZATION_USED_TOPIC, collectChainEvidence, createQuote, createRpcChainReader, createSimulatedAdapter,
  createSimulatedAuthorization, hashOrderInput, TRANSFER_TOPIC, type EvidenceLimits,
} from "@fulfill402/payments";
import { loadDatasetFixture } from "@fulfill402/runtime";
import { secretFiles, startService } from "@fulfill402/runtime/testing";
import { startConsumer } from "../../../worker/src/consumer.ts";
import { dispatchOutbox } from "../../../worker/src/dispatcher.ts";
import { LOCAL_BUYER_ID } from "../../src/auth.ts";
import { PurchaseService, type PurchaseHooks } from "../../src/purchase.ts";
import { Reconciler } from "../../src/reconciler.ts";

const GOLDEN = readFileSync(new URL("../../../../fixtures/expected-report.json", import.meta.url), "utf8");
const dataset = loadDatasetFixture().bytes;
const ORIGIN = "http://127.0.0.1:3402";
const ASSET = createQuote(`${ORIGIN}/api/orders/x/purchase`, "base-sepolia").asset;
const PAYER = `0x${"1f".repeat(20)}`;

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");
const hex = (value: bigint): string => `0x${value.toString(16)}`;
const word = (value: bigint): string => value.toString(16).padStart(64, "0");
const pad32 = (address: string): string => `0x${address.slice(2).padStart(64, "0")}`;
const blockHash = (block: bigint): string => `0x${sha(`block-${block}`)}`;
const txHash = (label: string): string => `0x${sha(`tx-${label}`)}`;

let databases: TestDatabase[] = [];
let pools: ReturnType<typeof createPool>[] = [];
let servers: Server[] = [];
let stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops) await stop();
  for (const server of servers) server.close();
  for (const pool of pools) await pool.end();
  for (const db of databases) await db.drop();
  databases = []; pools = []; servers = []; stops = [];
});

// ---------------------------------------------------------------- deterministic JSON-RPC chain
interface Use { tx: string; block: bigint; nonce: string; payTo: string; amount: bigint }
interface FakeChain {
  head: bigint;
  uses: Use[];
  /** `${payer}:${nonce}` answered as used by authorizationState. */
  usedNonces: Set<string>;
  /** The next this-many requests answer HTTP 503. */
  failures: number;
  calls: { method: string; params: unknown[] }[];
}

function usedLog(use: Use) {
  return { address: ASSET, topics: [AUTHORIZATION_USED_TOPIC, pad32(PAYER), use.nonce], data: "0x", blockNumber: hex(use.block),
    blockHash: blockHash(use.block), transactionHash: use.tx, logIndex: "0x0", removed: false };
}
function transferLog(use: Use) {
  return { address: ASSET, topics: [TRANSFER_TOPIC, pad32(PAYER), pad32(use.payTo)], data: `0x${word(use.amount)}`, blockNumber: hex(use.block),
    blockHash: blockHash(use.block), transactionHash: use.tx, logIndex: "0x1", removed: false };
}

function answer(chain: FakeChain, method: string, params: unknown[]): unknown {
  const visible = chain.uses.filter(use => use.block <= chain.head);
  switch (method) {
    case "eth_chainId": return hex(84532n);
    case "eth_blockNumber": return hex(chain.head);
    case "eth_getLogs": {
      const filter = params[0] as { address: string; topics: string[]; fromBlock: string; toBlock: string };
      const [from, to] = [BigInt(filter.fromBlock), BigInt(filter.toBlock)];
      return visible.filter(use => filter.address === ASSET && filter.topics[1] === pad32(PAYER) && filter.topics[2] === use.nonce
        && use.block >= from && use.block <= to).map(usedLog);
    }
    case "eth_getTransactionReceipt": {
      const use = visible.find(candidate => candidate.tx === params[0]);
      return use ? { transactionHash: use.tx, status: "0x1", blockNumber: hex(use.block), blockHash: blockHash(use.block), logs: [usedLog(use), transferLog(use)] } : null;
    }
    case "eth_getBlockByNumber": {
      const block = BigInt(params[0] as string);
      return block <= chain.head ? { hash: blockHash(block), timestamp: hex(1_700_000_000n + block * 2n) } : null;
    }
    case "eth_call": {
      const data = (params[0] as { data: string }).data;
      const key = `0x${data.slice(34, 74)}:0x${data.slice(74)}`;
      return `0x${word(chain.usedNonces.has(key) ? 1n : 0n)}`;
    }
    default: return null;
  }
}

async function startChain(head: bigint): Promise<{ chain: FakeChain; url: string }> {
  const chain: FakeChain = { head, uses: [], usedNonces: new Set(), failures: 0, calls: [] };
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", chunk => { body += String(chunk); });
    req.on("end", () => {
      const request = JSON.parse(body) as { id: number; method: string; params: unknown[] };
      chain.calls.push({ method: request.method, params: request.params });
      if (chain.failures > 0) { chain.failures -= 1; res.writeHead(503).end(); return; }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: answer(chain, request.method, request.params) }));
    });
  });
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { chain, url: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
}

const reader = (url: string) => createRpcChainReader({ url, timeoutMs: 2000, attempts: 3, backoffMs: 5, maxBackoffMs: 20 });
const logRanges = (chain: FakeChain) => chain.calls.filter(call => call.method === "eth_getLogs")
  .map(call => { const filter = call.params[0] as { fromBlock: string; toBlock: string }; return [Number(BigInt(filter.fromBlock)), Number(BigInt(filter.toBlock))]; });

// ---------------------------------------------------------------- persisted state helpers
async function database(): Promise<{ db: TestDatabase; pool: ReturnType<typeof createPool> }> {
  const db = await createMigratedTestDatabase();
  databases.push(db);
  const pool = createPool(db.runtime, { applicationName: "m3b-tests", max: 10 });
  pools.push(pool);
  return { db, pool };
}

const inputFor = (runId: string): OrderInput => ({ runId, jobType: "csv-report-v1", datasetVersion: "synthetic-sales-v1", fixtureHash: DATASET_SHA256 });

/**
 * A real (Base Sepolia mode) payment exactly as the purchase path leaves it when settlement was
 * dispatched and its outcome was lost: bound, SUBMITTING with a recorded scan start, then UNRESOLVED,
 * each step with its event. No broadcast hash is known, so only the lost-hash scan can settle it.
 */
async function realPayment(pool: ReturnType<typeof createPool>, runId: string, scanFrom: bigint, validBefore = 4_000_000_000n) {
  const [orderId, intentId, paymentId] = [randomUUID(), randomUUID(), randomUUID()];
  const quote = createQuote(`${ORIGIN}/api/orders/${orderId}/purchase`, "base-sepolia");
  const nonce = `0x${randomBytes(32).toString("hex")}`;
  await withRunTransaction(pool, runId, async tx => {
    await tx.query("INSERT INTO app.orders (id, run_id, buyer_id, idempotency_key, input_hash, job_type, dataset_version) VALUES ($1,$2,$3,$4,$5,$6,$7)",
      [orderId, runId, LOCAL_BUYER_ID, `real-${randomBytes(8).toString("hex")}`, hashOrderInput(inputFor(runId)), "csv-report-v1", "synthetic-sales-v1"]);
    await tx.query(`INSERT INTO app.payment_intents (id, order_id, network, asset, pay_to, amount_atomic, scheme, resource_url, quote_expires_at, confirmation_depth)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [intentId, orderId, quote.network, quote.asset, quote.payTo, quote.amountAtomic, quote.scheme, quote.resourceUrl, quote.quoteExpiresAt, quote.confirmationDepth]);
    await tx.appendEvent({ eventType: "order.intent_created", entityType: "order", entityId: orderId, actor: "api", data: { executionState: "AWAITING_PAYMENT" } });
    await tx.query(`INSERT INTO app.payments (id, order_id, intent_id, mode, network, asset, payer, nonce, authorization_digest, valid_after, valid_before)
      VALUES ($1,$2,$3,'base-sepolia',$4,$5,$6,$7,$8,0,$9)`,
    [paymentId, orderId, intentId, quote.network, quote.asset, PAYER, nonce, sha(nonce), validBefore.toString()]);
    await tx.query("UPDATE app.orders SET state='PAYMENT_PENDING' WHERE id=$1", [orderId]);
    await tx.query("UPDATE app.payments SET state='SUBMITTING', dispatch_started_at=now(), scan_from_block=$2 WHERE id=$1", [paymentId, scanFrom.toString()]);
    await tx.appendEvent({ eventType: "payment.submission_started", entityType: "payment", entityId: paymentId, actor: "api", data: { paymentState: "SUBMITTING" } });
  });
  await withRunTransaction(pool, runId, async tx => {
    await tx.query("UPDATE app.payments SET state='UNRESOLVED', error_code='settlement_unresolved' WHERE id=$1", [paymentId]);
    await tx.query("UPDATE app.orders SET state='PAYMENT_UNRESOLVED' WHERE id=$1", [orderId]);
    await tx.appendEvent({ eventType: "payment.unresolved", entityType: "payment", entityId: paymentId, actor: "api", data: { paymentState: "UNRESOLVED" } });
  });
  const use = (block: bigint, label = orderId): Use => ({ tx: txHash(label), block, nonce, payTo: quote.payTo, amount: BigInt(quote.amountAtomic) });
  return { orderId, paymentId, nonce, quote, use };
}

async function realSetup(head: bigint, limits: EvidenceLimits, backoff = { baseMs: 0, maxMs: 0 }) {
  const { pool } = await database();
  const run = await createRun(pool, { paymentMode: "base-sepolia", fixtureHash: DATASET_SHA256 });
  const { chain, url } = await startChain(head);
  const service = new PurchaseService({ pool, adapter: createSimulatedAdapter(pool), publicOrigin: ORIGIN });
  const reconciler = new Reconciler({ service, chain: reader(url), limits, backoff, intervalMs: 50 });
  return { pool, runId: run.runId, chain, url, reconciler };
}

async function stateOf(pool: ReturnType<typeof createPool>, orderId: string) {
  const { rows } = await pool.query<{ order: string; payment: string; tx_hash: string | null; receipt_block_hash: string | null; confirmed: boolean; outbox: number;
    attempts: number; outcome: string | null; cursor: string | null; candidate: string | null; checks: number | null }>(
    `SELECT o.state AS order, p.state AS payment, p.tx_hash, p.receipt_block_hash, p.confirmed_at IS NOT NULL AS confirmed,
       (SELECT count(*)::int FROM app.admission_outbox b WHERE b.order_id = o.id) AS outbox,
       (SELECT count(*)::int FROM app.job_attempts a WHERE a.order_id = o.id) AS attempts,
       r.last_outcome AS outcome, r.scan_cursor::text AS cursor, r.candidate_tx_hash AS candidate, r.checks
     FROM app.orders o JOIN app.payments p ON p.order_id = o.id LEFT JOIN app.payment_reconciliation r ON r.payment_id = p.id WHERE o.id = $1`, [orderId]);
  return rows[0]!;
}

async function eventTypes(pool: ReturnType<typeof createPool>, runId: string, entityId: string) {
  return (await readEvents(pool, runId, 0, 500)).events.filter(event => event.entityId === entityId).map(event => `${event.eventType}:${event.actor}`);
}

describe("M3b settlement reconciliation over bounded RPC reads", () => {
  it("D1: the startup pass admits a lost-hash payment from bounded, retried RPC reads; a periodic pass admits one confirmed later", async () => {
    const { pool, runId, chain, reconciler } = await realSetup(108n, { maxRange: 4n, maxReads: 5 }, { baseMs: 20, maxMs: 40 });
    const early = await realPayment(pool, runId, 100n);
    const late = await realPayment(pool, runId, 100n);
    chain.uses.push(early.use(103n));
    chain.failures = 1; // the first read is refused once and retried with backoff
    expect(await stateOf(pool, early.orderId)).toMatchObject({ order: "PAYMENT_UNRESOLVED", payment: "UNRESOLVED", outbox: 0 });

    reconciler.start();
    stops.push(() => reconciler.stop());
    await waitFor(async () => (await stateOf(pool, early.orderId)).outcome === "admitted", "the startup pass to admit the payment");
    const admitted = await stateOf(pool, early.orderId);
    expect(admitted).toMatchObject({ order: "QUEUED", payment: "SETTLED", tx_hash: txHash(early.orderId), receipt_block_hash: blockHash(103n),
      confirmed: true, outbox: 1, attempts: 0, outcome: "admitted" });
    expect(await eventTypes(pool, runId, (await pool.query<{ id: string }>("SELECT id FROM app.payments WHERE order_id=$1", [early.orderId])).rows[0]!.id))
      .toEqual(["payment.submission_started:api", "payment.unresolved:api", "payment.chain_confirmed:reconciler", "payment.reconciled:reconciler"]);
    expect(chain.calls[0]!.method).toBe("eth_chainId");
    expect(chain.calls[1]!.method).toBe("eth_chainId"); // the refused read, retried
    const ranges = logRanges(chain);
    expect(ranges.every(([from, to]) => from! >= 100 && to! - from! + 1 <= 4)).toBe(true);
    // The startup pass has examined the second payment too and found nothing yet; only a later pass can admit it.
    await waitFor(async () => (await stateOf(pool, late.orderId)).outcome === "settlement_not_observed", "the startup pass to examine the second payment");
    const examined = await stateOf(pool, late.orderId);
    expect(examined).toMatchObject({ payment: "UNRESOLVED", outbox: 0 });

    // The late transfer is mined after the first passes; only a later periodic pass can see it.
    chain.uses.push(late.use(109n));
    chain.head = 112n;
    await waitFor(async () => (await stateOf(pool, late.orderId)).outcome === "admitted", "a periodic pass to admit the later payment");
    const admittedLater = await stateOf(pool, late.orderId);
    expect(admittedLater).toMatchObject({ order: "QUEUED", tx_hash: txHash(late.orderId), receipt_block_hash: blockHash(109n), outbox: 1 });
    expect(admittedLater.checks!).toBeGreaterThan(examined.checks!);
    expect(logRanges(chain).every(([from, to]) => to! - from! + 1 <= 4)).toBe(true);
  });

  it("D2: evidence found before a scan ran out of reads survives the pause and settles the resumed pass", async () => {
    const { pool, runId, chain, reconciler } = await realSetup(9n, { maxRange: 5n, maxReads: 1 });
    const paid = await realPayment(pool, runId, 0n);
    chain.uses.push(paid.use(3n));
    chain.usedNonces.add(`${PAYER}:${paid.nonce}`);

    expect(await reconciler.pass()).toEqual([{ paymentId: expect.any(String), orderId: paid.orderId, outcome: "scan_incomplete" }]);
    expect(await stateOf(pool, paid.orderId)).toMatchObject({ payment: "UNRESOLVED", outbox: 0, cursor: "5", candidate: txHash(paid.orderId), checks: 1 });
    expect(logRanges(chain)).toEqual([[0, 4]]);

    expect(await reconciler.pass()).toEqual([{ paymentId: expect.any(String), orderId: paid.orderId, outcome: "admitted" }]);
    expect(logRanges(chain)).toEqual([[0, 4], [5, 9]]);
    expect(await stateOf(pool, paid.orderId)).toMatchObject({ order: "QUEUED", payment: "SETTLED", tx_hash: txHash(paid.orderId), receipt_block_hash: blockHash(3n), outbox: 1, cursor: "9" });
  });

  it("D2: a resumed scan with the same chain but no persisted candidate concludes nonce_used_without_matching_transfer", async () => {
    const { chain, url } = await startChain(9n);
    const quote = createQuote(`${ORIGIN}/api/orders/y/purchase`, "base-sepolia");
    const nonce = `0x${"ab".repeat(32)}`;
    chain.uses.push({ tx: txHash("y"), block: 3n, nonce, payTo: quote.payTo, amount: BigInt(quote.amountAtomic) });
    chain.usedNonces.add(`${PAYER}:${nonce}`);
    const request = { binding: { mode: "base-sepolia" as const, network: quote.network, asset: quote.asset, payer: PAYER, nonce, digest: sha(nonce), validAfter: "0", validBefore: "4000000000" },
      quote, scanFromBlock: 0n, limits: { maxRange: 5n, maxReads: 1 } };
    const first = await collectChainEvidence(reader(url), request);
    expect(first).toMatchObject({ state: "unresolved", code: "scan_incomplete", resumeFrom: 5n, candidateTxHash: txHash("y") });
    expect(await collectChainEvidence(reader(url), { ...request, resumeFrom: 5n })).toMatchObject({ state: "unresolved", code: "nonce_used_without_matching_transfer" });
    expect(await collectChainEvidence(reader(url), { ...request, resumeFrom: 5n, candidateTxHash: first.candidateTxHash! })).toMatchObject({ state: "confirmed" });
  });

  it("T18: an unreadable node, a used nonce alone, an expired unused authorization or a mismatched transfer leaves the payment UNRESOLVED and starts no work", async () => {
    const { pool, runId, chain, reconciler } = await realSetup(50n, { maxRange: 100n, maxReads: 2 });
    const nonceOnly = await realPayment(pool, runId, 10n);
    chain.usedNonces.add(`${PAYER}:${nonceOnly.nonce}`);
    const expired = await realPayment(pool, runId, 10n, 1000n);
    const mismatch = await realPayment(pool, runId, 10n);
    chain.uses.push({ ...mismatch.use(20n), amount: BigInt(mismatch.quote.amountAtomic) - 1n });

    chain.failures = 1000;
    const down = await reconciler.pass();
    expect(down.map(item => item.outcome)).toEqual(["evidence_unavailable", "evidence_unavailable", "evidence_unavailable"]);
    chain.failures = 0;
    const outcomes = Object.fromEntries((await reconciler.pass()).map(item => [item.orderId, item.outcome]));
    expect(outcomes).toEqual({ [nonceOnly.orderId]: "nonce_used_without_matching_transfer", [expired.orderId]: "authorization_expired_unused", [mismatch.orderId]: "evidence_mismatch" });
    for (const order of [nonceOnly, expired, mismatch]) {
      expect(await stateOf(pool, order.orderId)).toMatchObject({ order: "PAYMENT_UNRESOLVED", payment: "UNRESOLVED", tx_hash: null, outbox: 0, attempts: 0, checks: 2 });
      expect((await eventTypes(pool, runId, order.paymentId)).at(-1)).toBe("payment.unresolved:api");
    }
  });

  it("D3: twenty permanently unresolved payments ahead of a settled-but-unadmitted one cannot starve it", async () => {
    const { pool } = await database();
    const run = await createRun(pool, { paymentMode: "simulated", fixtureHash: DATASET_SHA256 });
    const input = inputFor(run.runId);
    const hooks: PurchaseHooks = {};
    const service = new PurchaseService({ pool, adapter: createSimulatedAdapter(pool), publicOrigin: ORIGIN, hooks });
    const open = async (key: string, lost: "dispatch" | "admission"): Promise<string> => {
      const order = (await service.create(input, key)).body;
      if (lost === "dispatch") hooks.afterBinding = () => Promise.reject(new Error("the API process stopped before settlement"));
      else hooks.beforeAdmissionCommit = () => { throw new Error("the admission write failed after settlement"); };
      try {
        await service.purchase(order.orderId, input, createSimulatedAuthorization(order.quote));
      } finally {
        delete hooks.afterBinding;
        delete hooks.beforeAdmissionCommit;
      }
      return order.orderId;
    };
    const stuck: string[] = [];
    for (let i = 0; i < 20; i += 1) stuck.push(await open(`d3-stuck-order-${String(i).padStart(4, "0")}`, "dispatch"));
    const recoverable = await open("d3-recoverable-order-0001", "admission");
    const journaled = await pool.query("SELECT 1 FROM app.simulated_settlements");
    expect(journaled.rowCount).toBe(1);
    expect((await stateOf(pool, recoverable)).payment).toBe("UNRESOLVED");

    // The unscheduled oldest-first selection a pass used to make never reaches the recoverable payment.
    const oldest = await pool.query<{ order_id: string }>(
      "SELECT order_id FROM app.payments WHERE state IN ('SUBMITTING','UNRESOLVED') ORDER BY created_at, id LIMIT 20");
    expect(oldest.rows.map(row => row.order_id)).toEqual(stuck);

    const reconciler = new Reconciler({ service, batch: 20, backoff: { baseMs: 60_000, maxMs: 60_000 } });
    const first = await reconciler.pass();
    expect(first.map(item => item.orderId)).toEqual(stuck);
    expect(new Set(first.map(item => item.outcome))).toEqual(new Set(["settlement_not_observed"]));
    expect((await stateOf(pool, recoverable)).payment).toBe("UNRESOLVED");

    expect(await reconciler.pass()).toEqual([{ paymentId: expect.any(String), orderId: recoverable, outcome: "admitted" }]);
    expect(await stateOf(pool, recoverable)).toMatchObject({ order: "QUEUED", payment: "SETTLED", outbox: 1, outcome: "admitted" });
    expect(await reconciler.pass()).toEqual([]);
    const schedule = await pool.query<{ checks: number; due_later: boolean; last_outcome: string }>(
      `SELECT r.checks, r.next_check_at > clock_timestamp() AS due_later, r.last_outcome FROM app.payment_reconciliation r
       JOIN app.payments p ON p.id = r.payment_id WHERE p.order_id = ANY($1::uuid[])`, [stuck]);
    expect(schedule.rows).toHaveLength(20);
    expect(schedule.rows.every(row => row.checks === 1 && row.due_later && row.last_outcome === "settlement_not_observed")).toBe(true);
    for (const orderId of stuck) expect(await stateOf(pool, orderId)).toMatchObject({ order: "PAYMENT_UNRESOLVED", outbox: 0, attempts: 0 });
  });

  it("D3: twenty payments whose admission keeps failing are backed off and cannot starve a recoverable one", async () => {
    const { pool } = await database();
    const run = await createRun(pool, { paymentMode: "simulated", fixtureHash: DATASET_SHA256 });
    const input = inputFor(run.runId);
    const hooks: PurchaseHooks = {};
    const failing = new Set<string>();
    // Real Postgres throughout; only the admission of the chosen orders fails, every time it is tried.
    class FailingAdmission extends PurchaseService {
      override async admit(...args: Parameters<PurchaseService["admit"]>): Promise<void> {
        if (failing.has(args[0].id)) throw new Error("the admission transaction failed for this order");
        return super.admit(...args);
      }
    }
    const service = new FailingAdmission({ pool, adapter: createSimulatedAdapter(pool), publicOrigin: ORIGIN, hooks });
    const lostAdmission = async (key: string): Promise<string> => {
      const order = (await service.create(input, key)).body;
      hooks.beforeAdmissionCommit = () => { throw new Error("the admission write failed after settlement"); };
      try {
        await service.purchase(order.orderId, input, createSimulatedAuthorization(order.quote));
      } finally {
        delete hooks.beforeAdmissionCommit;
      }
      return order.orderId;
    };
    const stuck: string[] = [];
    for (let i = 0; i < 20; i += 1) stuck.push(await lostAdmission(`d3-failing-admission-${String(i).padStart(4, "0")}`));
    const recoverable = await lostAdmission("d3-recoverable-admission-0001");
    stuck.forEach(orderId => failing.add(orderId));
    expect((await pool.query("SELECT 1 FROM app.simulated_settlements")).rowCount).toBe(21);

    const errors: unknown[] = [];
    const reconciler = new Reconciler({ service, batch: 20, backoff: { baseMs: 60_000, maxMs: 60_000 }, onError: error => errors.push(error) });
    const first = await reconciler.pass();
    expect(first.map(item => item.orderId)).toEqual(stuck);
    const second = await reconciler.pass();
    expect(second.map(item => [item.orderId, item.outcome])).toEqual([[recoverable, "admitted"]]);
    expect(new Set(first.map(item => item.outcome))).toEqual(new Set(["admission_failed"]));
    expect(errors).toHaveLength(20);
    expect(await reconciler.pass()).toEqual([]);
    expect(await stateOf(pool, recoverable)).toMatchObject({ order: "QUEUED", payment: "SETTLED", outbox: 1 });
    for (const orderId of stuck) {
      expect(await stateOf(pool, orderId)).toMatchObject({ order: "PAYMENT_UNRESOLVED", payment: "UNRESOLVED", outbox: 0, outcome: "admission_failed", checks: 1 });
    }
  });
});

describe("T20/D8: upgrading a populated M2 database", () => {
  /** The runtime grants M2's access step made on a 0001 schema: the same statements, on the tables 0001 created. */
  async function grantM2Access(db: TestDatabase): Promise<void> {
    const client = await connectClient(db.migrator, "t20-m2-access");
    try {
      const role = client.escapeIdentifier(db.runtime.user);
      await client.query(`GRANT USAGE ON SCHEMA app, migrations TO ${role}`);
      for (const [table, privileges] of Object.entries(RUNTIME_TABLE_PRIVILEGES)) {
        if (table !== "payment_reconciliation") await client.query(`GRANT ${privileges.join(", ")} ON TABLE app.${table} TO ${role}`);
      }
      await client.query(`GRANT SELECT ON TABLE migrations.history TO ${role}`);
    } finally {
      await client.end();
    }
  }

  async function dump(pool: ReturnType<typeof createPool>): Promise<Record<string, unknown[]>> {
    const tables = ["demo_runs", "orders", "payment_intents", "payments", "simulated_settlements", "admission_outbox", "events"];
    const out: Record<string, unknown[]> = {};
    for (const table of tables) out[table] = (await pool.query<{ row: unknown }>(`SELECT to_jsonb(t) AS row FROM app.${table} t ORDER BY to_jsonb(t)::text`)).rows.map(row => row.row);
    return out;
  }

  it("keeps every order, payment, event and trace, reports a compatible schema, and runs M3b recovery on the retained rows", async () => {
    const db = await createTestDatabase();
    databases.push(db);
    const all = loadMigrations();
    expect(all.map(migration => migration.version)).toEqual([1, 2, 3]);
    const admin = await connectClient(db.admin, "t20-provision");
    try {
      await provisionDatabase(admin, { database: db.admin.database, migrator: { user: db.migrator.user, password: db.migrator.password },
        runtime: { user: db.runtime.user, password: db.runtime.password } });
    } finally {
      await admin.end();
    }
    expect((await runMigrations(db.migrator, { migrations: all.slice(0, 1) })).applied).toEqual([1]);
    await installQueue(db.migrator);
    await grantM2Access(db);
    const pool = createPool(db.runtime, { applicationName: "t20-tests", max: 10 });
    pools.push(pool);

    // M2 traffic on the M2 schema: one admitted order, one whose admission write was lost after the
    // simulated settlement (T04), one still awaiting payment.
    const run = await createRun(pool, { paymentMode: "simulated", fixtureHash: DATASET_SHA256 });
    const input = inputFor(run.runId);
    const hooks: PurchaseHooks = {};
    const service = new PurchaseService({ pool, adapter: createSimulatedAdapter(pool), publicOrigin: ORIGIN, hooks });
    const paid = (await service.create(input, "t20-admitted-order-0001")).body;
    expect((await service.purchase(paid.orderId, input, createSimulatedAuthorization(paid.quote))).body).toMatchObject({ paymentState: "SETTLED", executionState: "QUEUED" });
    const lost = (await service.create(input, "t20-lost-admission-0001")).body;
    hooks.beforeAdmissionCommit = () => { throw new Error("the admission write failed after settlement"); };
    await service.purchase(lost.orderId, input, createSimulatedAuthorization(lost.quote));
    delete hooks.beforeAdmissionCommit;
    const waiting = (await service.create(input, "t20-awaiting-order-0001")).body;
    const before = await dump(pool);
    const trace = await readEvents(pool, run.runId, 0, 500);
    expect(before["orders"]).toHaveLength(3);
    expect(before["payments"]).toHaveLength(2);
    expect(trace.events.length).toBeGreaterThan(8);
    await expect(checkSchemaCompatibility(pool, db.runtime)).rejects.toMatchObject({ code: "schema_not_migrated" });

    // The supported startup path: the schema step lab:up runs (migrate CLI), then the services' check.
    const upgraded = await setupDatabase({ admin: db.admin, migrator: db.migrator, runtime: db.runtime });
    expect(upgraded.applied).toEqual([2, 3]);
    expect(await checkSchemaCompatibility(pool, db.runtime)).toMatchObject({ schemaVersion: 3, queue: "compatible" });
    expect(await dump(pool)).toEqual(before);
    expect(await readEvents(pool, run.runId, 0, 500)).toEqual(trace);

    // The new code works on the retained rows: the reconciler admits the lost admission from the
    // retained simulator journal, and both paid orders execute to the golden report.
    expect((await new Reconciler({ service }).pass()).map(item => [item.orderId, item.outcome])).toEqual([[lost.orderId, "admitted"]]);
    const queue: ReportQueue = await openReportQueue(db.runtime, "t20-queue", { supervise: true });
    stops.push(() => queue.stop());
    const consumer = await startConsumer({ db: db.runtime, dataset, applicationName: "t20-consumer" });
    stops.unshift(() => consumer.stop());
    expect(await dispatchOutbox({ pool, queue })).toEqual({ delivered: 2, failed: 0 });
    const completed = async () => (await pool.query("SELECT 1 FROM app.orders WHERE state='COMPLETED'")).rowCount === 2;
    await waitFor(completed, "both retained paid orders to complete", 30_000);
    const results = await pool.query<{ order_id: string; canonical_json_text: string }>("SELECT order_id, canonical_json_text FROM app.results ORDER BY order_id");
    expect(results.rows.map(row => row.order_id).sort()).toEqual([paid.orderId, lost.orderId].sort());
    expect(results.rows.every(row => row.canonical_json_text === GOLDEN)).toBe(true);
    expect((await pool.query("SELECT state FROM app.orders WHERE id=$1", [waiting.orderId])).rows[0]).toEqual({ state: "AWAITING_PAYMENT" });
    const after = await readEvents(pool, run.runId, 0, 500);
    expect(after.events.slice(0, trace.events.length)).toEqual(trace.events);
    expect(after.events[trace.events.length]!.seq).toBe(trace.events.at(-1)!.seq + 1);
  }, 60_000);
});

describe("D1: the API process reconciles through its configured chain reader", () => {
  const API_MAIN = fileURLToPath(new URL("../../src/main.ts", import.meta.url));

  it("admits a lost-hash payment in the process's startup pass and a later one in a periodic pass, and never prints the endpoint", async () => {
    const { db, pool } = await database();
    const run = await createRun(pool, { paymentMode: "base-sepolia", fixtureHash: DATASET_SHA256 });
    const { chain, url } = await startChain(108n);
    const early = await realPayment(pool, run.runId, 100n);
    const late = await realPayment(pool, run.runId, 100n);
    chain.uses.push(early.use(103n));
    const probe = createServer();
    probe.listen(0, "127.0.0.1");
    await once(probe, "listening");
    const port = (probe.address() as { port: number }).port;
    await new Promise<void>(resolve => probe.close(() => resolve()));
    const secrets = secretFiles({ runtime: db.runtime.password, buyer_token: `f402_buyer_${"3a".repeat(32)}`, operator_code: "4b".repeat(16), rpc_url: url });
    const api = startService(API_MAIN, {
      DB_HOST: db.runtime.host, DB_PORT: String(db.runtime.port), DB_NAME: db.database, DB_USER: db.runtime.user, DB_PASSWORD_FILE: secrets.path("runtime"),
      API_HOST: "127.0.0.1", API_PORT: String(port), API_PUBLIC_ORIGIN: `http://127.0.0.1:${port}`,
      BUYER_API_TOKEN_FILE: secrets.path("buyer_token"), OPERATOR_BOOTSTRAP_CODE_FILE: secrets.path("operator_code"),
      RECONCILER_RPC_URL_FILE: secrets.path("rpc_url"), LOG_LEVEL: "info",
    });
    stops.push(async () => {
      if (api.child.exitCode === null && api.child.signalCode === null) await api.stop("SIGKILL");
      secrets.remove();
    });
    expect(await api.waitForEvent("api_ready", 30_000)).toMatchObject({ paymentMode: "simulated", chainReconciliation: "configured" });

    // The first pass of the new process admits the payment whose transfer is already confirmed: one check, then admitted.
    // The schedule row is written right after the admission commits; wait for both.
    await waitFor(async () => (await stateOf(pool, early.orderId)).outcome === "admitted", "the API process's startup pass", 20_000);
    expect(await stateOf(pool, early.orderId)).toMatchObject({ order: "QUEUED", tx_hash: txHash(early.orderId), receipt_block_hash: blockHash(103n),
      outbox: 1, outcome: "admitted", checks: 1 });
    // The startup pass has examined the second payment too and found nothing yet; only a later pass can admit it.
    await waitFor(async () => (await stateOf(pool, late.orderId)).outcome === "settlement_not_observed", "the startup pass to examine the second payment", 20_000);
    const examined = await stateOf(pool, late.orderId);
    expect(examined).toMatchObject({ payment: "UNRESOLVED", outbox: 0 });

    // A transfer mined after the startup pass is found only by a later periodic pass of the same process.
    chain.uses.push(late.use(109n));
    chain.head = 112n;
    await waitFor(async () => (await stateOf(pool, late.orderId)).outcome === "admitted", "a periodic pass of the API process", 40_000);
    const later = await stateOf(pool, late.orderId);
    expect(later).toMatchObject({ order: "QUEUED", tx_hash: txHash(late.orderId), receipt_block_hash: blockHash(109n), outbox: 1, outcome: "admitted" });
    expect(later.checks!).toBeGreaterThan(examined.checks!);
    expect(logRanges(chain).every(([from, to]) => from! >= 100 && to! - from! + 1 <= 2000)).toBe(true);
    expect(api.output()).not.toContain(url);
  }, 90_000);
});
