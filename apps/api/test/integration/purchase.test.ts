import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest, type Server } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { DATASET_SHA256, orderStatusSchema, type OrderInput, type OrderStatus } from "@fulfill402/contracts";
import { completeRun, createPool, createRun } from "@fulfill402/db";
import { createGate, createMigratedTestDatabase, type TestDatabase } from "@fulfill402/db/testing";
import { createSimulatedAdapter, createSimulatedAuthorization, type PaymentAdapter } from "@fulfill402/payments";
import { createLogger } from "@fulfill402/runtime";
import { createApp } from "../../src/app.ts";
import { createAuth } from "../../src/auth.ts";
import type { PurchaseHooks } from "../../src/purchase.ts";
import { createSimulatedRun, fixtureHash } from "../../../../scripts/lab/lib/operator.ts";

const buyerToken = `f402_buyer_${"3a".repeat(32)}`;
const bootstrapCode = "4b".repeat(16);
const dist = mkdtempSync(join(tmpdir(), "f402-m2-api-"));
writeFileSync(join(dist, "index.html"), "<!doctype html><title>purchase tests</title>");
let db: TestDatabase;
let pool: ReturnType<typeof createPool>;
let server: Server;
let base: string;
let input: OrderInput;
let hooks: PurchaseHooks;
let adapter: PaymentAdapter;
let calls: { verify: number; settle: number; reconcile: number };
let output: string;

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, "127.0.0.1", resolve));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  return port;
}

beforeEach(async () => {
  db = await createMigratedTestDatabase();
  pool = createPool(db.runtime, { applicationName: "m2-api-tests", max: 30 });
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const auth = await createAuth(pool, { publicOrigin: base, buyerToken, operatorBootstrapCode: bootstrapCode });
  const original = createSimulatedAdapter(pool);
  calls = { verify: 0, settle: 0, reconcile: 0 };
  adapter = {
    ...original,
    verify: async (...args) => { calls.verify += 1; return original.verify(...args); },
    settle: async (...args) => { calls.settle += 1; return original.settle(...args); },
    reconcile: async (...args) => { calls.reconcile += 1; return original.reconcile(...args); },
  };
  hooks = {};
  output = "";
  const app = createApp({
    health: async () => { throw new Error("not used"); }, webDistDir: dist,
    logger: createLogger("m2-api-tests", "info", { write: chunk => { output += String(chunk); } }),
    purchase: { pool, adapter, auth, publicOrigin: base, hooks },
  });
  server = app.listen(port, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  const run = await createRun(pool, { paymentMode: "simulated", fixtureHash: DATASET_SHA256 });
  input = { runId: run.runId, jobType: "csv-report-v1", datasetVersion: "synthetic-sales-v1", fixtureHash: DATASET_SHA256 };
});

afterEach(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  await pool.end();
  await db.drop();
});
afterAll(() => rmSync(dist, { recursive: true, force: true }));

function request(path: string, body?: unknown, headers: Record<string, string> = {}, method = body === undefined ? "GET" : "POST"): Promise<Response> {
  return fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${buyerToken}`, ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
function rawPost(path: string, body: unknown, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(`${base}${path}`, { method: "POST", headers: { authorization: `Bearer ${buyerToken}`, "content-type": "application/json", ...headers } }, response => {
      response.resume();
      response.once("end", () => resolve(response.statusCode!));
    });
    req.once("error", reject);
    req.end(typeof body === "string" ? body : JSON.stringify(body));
  });
}
async function create(key = "purchase-key-0001", body: OrderInput = input): Promise<OrderStatus> {
  const response = await request("/api/orders", body, { "idempotency-key": key });
  expect(response.status).toBe(201);
  return orderStatusSchema.parse(await response.json());
}
function path(url: string): string { return new URL(url).pathname; }
async function counts(): Promise<{ orders: number; intents: number; payments: number; settled: number; outbox: number; results: number }> {
  const { rows } = await pool.query(`SELECT
    (SELECT count(*)::int FROM app.orders) AS orders,
    (SELECT count(*)::int FROM app.payment_intents) AS intents,
    (SELECT count(*)::int FROM app.payments) AS payments,
    (SELECT count(*)::int FROM app.simulated_settlements) AS settled,
    (SELECT count(*)::int FROM app.admission_outbox) AS outbox,
    (SELECT count(*)::int FROM app.results) AS results`);
  return rows[0];
}
async function paid(order: OrderStatus, header = createSimulatedAuthorization(order.quote)): Promise<Response> {
  return request(path(order.purchaseUrl), input, { "payment-signature": header });
}
/** A second API process on the same database, as after a restart; requests go to it directly. */
async function restartedApi(restartHooks: PurchaseHooks = {}) {
  const port = await freePort();
  const restartedBase = `http://127.0.0.1:${port}`;
  const app = createApp({
    health: async () => { throw new Error("not used"); }, webDistDir: dist,
    logger: createLogger("m2-api-tests", "fatal", { write: () => undefined }),
    purchase: { pool, adapter, publicOrigin: base, hooks: restartHooks,
      auth: await createAuth(pool, { publicOrigin: base, buyerToken, operatorBootstrapCode: bootstrapCode, internalHost: `127.0.0.1:${port}` }) },
  });
  const listening = app.listen(port, "127.0.0.1");
  await new Promise<void>(resolve => listening.once("listening", resolve));
  return {
    send: (target: string, body?: unknown, headers: Record<string, string> = {}) =>
      fetch(`${restartedBase}${target}`, { method: body === undefined ? "GET" : "POST",
        headers: { authorization: `Bearer ${buyerToken}`, ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
    close: () => new Promise<void>(resolve => listening.close(() => resolve())),
  };
}

/** Binds a payment through the current app and leaves it SUBMITTING, as if that API process stopped before settling. */
async function abandonedDispatch(order: OrderStatus, header: string) {
  const bound = createGate();
  const crashed = createGate();
  hooks.afterBinding = async () => { bound.open(); await crashed.opened; };
  const first = paid(order, header);
  await bound.opened;
  return { first, crashed };
}

interface Wire {
  resource: { url: string };
  accepted: { network: string; asset: string };
  payload: { authorization: { to: string; from: string; value: string; validBefore: string } };
}
function mutate(header: string, change: (value: Wire) => void): string {
  const value = JSON.parse(Buffer.from(header, "base64").toString("utf8")) as Wire;
  change(value);
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64");
}

describe("idempotent simulated admission", () => {
  it("T01: serializes twenty identical creates into one order, quote and intent event", async () => {
    const responses = await Promise.all(Array.from({ length: 20 }, () => request("/api/orders", input, { "idempotency-key": "concurrent-key-0001" })));
    expect(responses.filter(response => response.status === 201)).toHaveLength(1);
    expect(responses.filter(response => response.status === 200)).toHaveLength(19);
    const orders = await Promise.all(responses.map(async response => orderStatusSchema.parse(await response.json())));
    expect(new Set(orders.map(order => order.orderId)).size).toBe(1);
    expect(await counts()).toMatchObject({ orders: 1, intents: 1, payments: 0, settled: 0, outbox: 0 });
    const events = await pool.query("SELECT event_type FROM app.events WHERE event_type='order.intent_created'");
    expect(events.rowCount).toBe(1);
  });

  it("refuses an order for an unknown run as invalid input before any payment", async () => {
    const response = await request("/api/orders", { ...input, runId: "33333333-3333-4333-8333-333333333333" }, { "idempotency-key": "purchase-key-0009" });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_request" });
    expect(await counts()).toMatchObject({ orders: 0, intents: 0 });
  });

  it("T02: rejects changed input under an existing key before payment and rejects new invalid input", async () => {
    await create();
    const changed = { ...input, fixtureHash: "0".repeat(64) };
    const conflict = await request("/api/orders", changed, { "idempotency-key": "purchase-key-0001" });
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toEqual({ error: "idempotency_conflict" });
    expect((await request("/api/orders", changed, { "idempotency-key": "purchase-key-0002" })).status).toBe(400);
    expect((await request("/api/orders", { ...input, extra: true }, { "idempotency-key": "purchase-key-0003" })).status).toBe(400);
    expect(calls).toEqual({ verify: 0, settle: 0, reconcile: 0 });
    expect(await counts()).toMatchObject({ orders: 1, payments: 0 });
  });

  it("binds before dispatch and twenty concurrent paid copies never dispatch a second settlement", async () => {
    const order = await create();
    const header = createSimulatedAuthorization(order.quote);
    const bound = createGate();
    const release = createGate();
    hooks.afterBinding = async () => { bound.open(); await release.opened; };
    const first = paid(order, header);
    await bound.opened;
    try {
      expect(calls).toMatchObject({ verify: 1, settle: 0 });
      const marker = await pool.query("SELECT state, dispatch_started_at FROM app.payments");
      expect(marker.rows[0]).toMatchObject({ state: "SUBMITTING" });
      expect(marker.rows[0]["dispatch_started_at"]).toBeInstanceOf(Date);
      const copies = await Promise.all(Array.from({ length: 20 }, () => paid(order, header)));
      for (const response of copies) {
        expect(response.status).toBe(202);
        expect(response.headers.get("payment-required")).toBeNull();
        expect(orderStatusSchema.parse(await response.json()).orderId).toBe(order.orderId);
      }
      expect(calls.settle).toBe(0);
      expect(await counts()).toMatchObject({ payments: 1, settled: 0, outbox: 0 });
    } finally { release.open(); }
    const response = await first;
    expect(response.status).toBe(202);
    expect(orderStatusSchema.parse(await response.json())).toMatchObject({ paymentState: "SETTLED", executionState: "QUEUED" });
    expect(calls.settle).toBe(1);
    expect(await counts()).toMatchObject({ payments: 1, settled: 1, outbox: 1, results: 0 });
  });

  it("resumes a dispatch abandoned by an earlier API process only when the buyer resends the same authorization", async () => {
    const order = await create();
    const header = createSimulatedAuthorization(order.quote);
    // Process A binds the payment and then stops making progress, as if it died before settling.
    const { first, crashed } = await abandonedDispatch(order, header);
    expect(calls).toMatchObject({ verify: 1, settle: 0 });

    // Process B: a restarted API on the same database.
    const restarted = await restartedApi();
    const viaRestarted = restarted.send;
    try {
      // Reads, unpaid requests and a different authorization never dispatch the abandoned payment.
      expect(orderStatusSchema.parse(await (await viaRestarted(path(order.statusUrl))).json())).toMatchObject({ paymentState: "SUBMITTING" });
      const unpaid = await viaRestarted(path(order.purchaseUrl), input);
      expect(unpaid.status).toBe(202);
      expect(unpaid.headers.get("payment-required")).toBeNull();
      expect((await viaRestarted(path(order.purchaseUrl), input, { "payment-signature": createSimulatedAuthorization(order.quote) })).status).toBe(400);
      expect(calls.settle).toBe(0);

      // Five concurrent resends of the journaled authorization resume it exactly once.
      const resent = await Promise.all(Array.from({ length: 5 }, () => viaRestarted(path(order.purchaseUrl), input, { "payment-signature": header })));
      const states = await Promise.all(resent.map(async response => orderStatusSchema.parse(await response.json())));
      expect(resent.every(response => response.status === 202)).toBe(true);
      expect(states.some(state => state.paymentState === "SETTLED")).toBe(true);
      expect(calls.settle).toBe(1);
      expect(await counts()).toMatchObject({ payments: 1, settled: 1, outbox: 1, results: 0 });
      const settledState = orderStatusSchema.parse(await (await viaRestarted(path(order.statusUrl))).json());
      expect(settledState).toMatchObject({ paymentState: "SETTLED", executionState: "QUEUED" });
    } finally {
      crashed.open();
      await restarted.close();
    }
    // If process A ever resumed, its settlement finds the existing receipt and admits nothing twice.
    expect((await first).status).toBe(202);
    expect(await counts()).toMatchObject({ payments: 1, settled: 1, outbox: 1 });
    const events = await pool.query(`SELECT event_type, safe_payload FROM app.events WHERE event_type IN ('order.admitted', 'payment.submission_started') ORDER BY seq`);
    expect(events.rows.filter(row => row.event_type === "order.admitted")).toHaveLength(1);
    expect(events.rows.filter(row => row.event_type === "payment.submission_started").map(row => row.safe_payload["resumed"] === true)).toEqual([false, true]);
  });

  it("does not dispatch again for a resend that read the payment as abandoned just before another resend resumed and admitted it", async () => {
    const order = await create();
    const header = createSimulatedAuthorization(order.quote);
    const { first, crashed } = await abandonedDispatch(order, header);
    const staleAtClaim = createGate();
    const releaseStale = createGate();
    let claims = 0;
    const restarted = await restartedApi({
      beforeResumeClaim: async () => {
        if (claims++ > 0) return;
        staleAtClaim.open();
        await releaseStale.opened;
      },
    });
    try {
      // The first resend reads SUBMITTING and stops just before claiming the resumption.
      const stale = restarted.send(path(order.purchaseUrl), input, { "payment-signature": header });
      await staleAtClaim.opened;
      // A second resend resumes and admits the payment meanwhile.
      const resumed = await restarted.send(path(order.purchaseUrl), input, { "payment-signature": header });
      expect(orderStatusSchema.parse(await resumed.json())).toMatchObject({ paymentState: "SETTLED", executionState: "QUEUED" });
      expect(calls.settle).toBe(1);
      releaseStale.open();
      const late = await stale;
      expect(late.status).toBe(202);
      expect(orderStatusSchema.parse(await late.json())).toMatchObject({ paymentState: "SETTLED" });
      expect(calls.settle).toBe(1);
      expect(await counts()).toMatchObject({ payments: 1, settled: 1, outbox: 1 });
    } finally {
      releaseStale.open();
      crashed.open();
      await restarted.close();
    }
    await first;
  });

  it("races twenty unbound verifications into one durable binding and settlement", async () => {
    const order = await create();
    const header = createSimulatedAuthorization(order.quote);
    const verified = createGate();
    const release = createGate();
    const original = adapter.verify;
    let arrived = 0;
    adapter.verify = async (...args) => {
      if (++arrived === 20) verified.open();
      await release.opened;
      return original(...args);
    };
    const pending = Array.from({ length: 20 }, () => paid(order, header));
    await verified.opened;
    try {
      expect(await counts()).toMatchObject({ payments: 0, settled: 0, outbox: 0 });
    } finally { release.open(); }
    const responses = await Promise.all(pending);
    expect(responses.every(response => response.status === 202)).toBe(true);
    const orders = await Promise.all(responses.map(async response => orderStatusSchema.parse(await response.json())));
    expect(new Set(orders.map(item => item.orderId)).size).toBe(1);
    expect(calls.verify).toBe(20);
    expect(calls.settle).toBe(1);
    expect(await counts()).toMatchObject({ orders: 1, payments: 1, settled: 1, outbox: 1, results: 0 });
  });

  it("T03: rejects a retained authorization under another order/key without verification or settlement", async () => {
    const first = await create();
    const header = createSimulatedAuthorization(first.quote);
    expect((await paid(first, header)).status).toBe(202);
    const second = await create("purchase-key-0002");
    const reused = mutate(header, value => { value["resource"].url = second.quote.resourceUrl; });
    const response = await paid(second, reused);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "authorization_bound_elsewhere" });
    expect(calls.verify).toBe(1);
    expect(calls.settle).toBe(1);
    expect(await counts()).toMatchObject({ orders: 2, payments: 1, outbox: 1, settled: 1 });
  });

  it("rechecks the locked run before a new binding, refusing it when the run closed during verification (recovery after closure: T04)", async () => {
    const order = await create();
    const reached = createGate();
    const release = createGate();
    const original = adapter.verify;
    adapter.verify = async (...args) => { reached.open(); await release.opened; return original(...args); };
    const pending = paid(order);
    await reached.opened;
    try { await completeRun(pool, input.runId, "ABANDONED"); }
    finally { release.open(); }
    const response = await pending;
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_request" });
    expect(calls.settle).toBe(0);
    expect(await counts()).toMatchObject({ payments: 0, settled: 0, outbox: 0 });
  });

  it("T04: retains independently committed settlement after aborted admission, then explicitly recovers once", async () => {
    const order = await create();
    let abort = true;
    hooks.beforeAdmissionCommit = () => { if (abort) { abort = false; throw new Error("injected admission rollback"); } };
    const response = await paid(order);
    expect(response.status).toBe(202);
    expect(orderStatusSchema.parse(await response.json())).toMatchObject({ paymentState: "UNRESOLVED", executionState: "PAYMENT_UNRESOLVED" });
    expect(await counts()).toMatchObject({ payments: 1, settled: 1, outbox: 0 });
    const beforeEvents = await pool.query("SELECT event_type FROM app.events WHERE event_type IN ('order.admitted','payment.simulated_settlement')");
    expect(beforeEvents.rowCount).toBe(0);
    // Closing the run must not erase a previously bound payment's recovery rights.
    await completeRun(pool, input.runId, "ABANDONED");
    // Discard the HTTP app and adapter before recovering; only committed database evidence remains.
    await new Promise<void>(resolve => server.close(() => resolve()));
    const recoveredAdapter = createSimulatedAdapter(pool);
    const newAuth = await createAuth(pool, { publicOrigin: base, buyerToken, operatorBootstrapCode: bootstrapCode });
    const app = createApp({
      health: async () => { throw new Error("not used"); }, webDistDir: dist,
      logger: createLogger("m2-api-tests", "fatal", { write: () => undefined }),
      purchase: { pool, publicOrigin: base, auth: newAuth, adapter: {
        ...recoveredAdapter,
        settle: async () => { calls.settle += 1; throw new Error("recovery must not dispatch settlement"); },
      } },
    });
    server = app.listen(Number(new URL(base).port), "127.0.0.1");
    await new Promise<void>(resolve => server.once("listening", resolve));
    const recovered = await request(path(order.statusUrl));
    expect(recovered.status).toBe(202);
    expect(recovered.headers.get("payment-response")).not.toBeNull();
    expect(orderStatusSchema.parse(await recovered.json())).toMatchObject({ orderId: order.orderId, paymentState: "SETTLED", executionState: "QUEUED" });
    await request(path(order.statusUrl));
    await request(path(order.purchaseUrl), input);
    expect(calls.settle).toBe(1);
    expect(await counts()).toMatchObject({ settled: 1, outbox: 1, results: 0 });
    const admitted = await pool.query("SELECT event_type FROM app.events WHERE event_type='order.admitted'");
    expect(admitted.rowCount).toBe(1);
  });

  it("T14: ambiguous settlement returns recoverable state and retries never reverify, settle or issue another challenge", async () => {
    adapter.settle = async () => { calls.settle += 1; return { state: "unresolved", code: "simulated_timeout" }; };
    const order = await create();
    const header = createSimulatedAuthorization(order.quote);
    expect((await paid(order, header)).status).toBe(202);
    for (const response of [await paid(order, header), await request(path(order.purchaseUrl), input), await request(path(order.statusUrl))]) {
      expect(response.status).toBe(202);
      expect(response.headers.get("payment-required")).toBeNull();
      expect(orderStatusSchema.parse(await response.json())).toMatchObject({ paymentState: "UNRESOLVED", executionState: "PAYMENT_UNRESOLVED" });
    }
    expect(calls.verify).toBe(1);
    expect(calls.settle).toBe(1);
    expect(await counts()).toMatchObject({ payments: 1, settled: 0, outbox: 0, results: 0 });
  });

  it("T16: wrong chain, asset, recipient, payer and amount are rejected before verification or settlement", async () => {
    const order = await create();
    const header = createSimulatedAuthorization(order.quote);
    const mutations: Array<(value: Wire) => void> = [
      value => { value["accepted"].network = "eip155:8453"; },
      value => { value["accepted"].asset = `0x${"9".repeat(40)}`; },
      value => { value["payload"].authorization.to = `0x${"9".repeat(40)}`; },
      value => { value["payload"].authorization.from = `0x${"9".repeat(40)}`; },
      value => { value["payload"].authorization.value = "10001"; },
      value => { value["payload"].authorization.validBefore = String(Math.floor(Date.now() / 1000) + 86_400); },
    ];
    for (const mutation of mutations) {
      const response = await paid(order, mutate(header, mutation));
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "payment_policy_rejected" });
    }
    expect(calls.verify).toBe(0);
    expect(calls.settle).toBe(0);
    expect(await counts()).toMatchObject({ payments: 0, settled: 0, outbox: 0 });
    expect(output.includes(header)).toBe(false);
    expect(output.includes(buyerToken)).toBe(false);
  });

  it("recovers already-settled state without payment headers, preserves its receipt and never dispatches again", async () => {
    const order = await create();
    const header = createSimulatedAuthorization(order.quote);
    const first = await paid(order, header);
    const receipt = first.headers.get("payment-response");
    expect(receipt).not.toBeNull();
    const second = await request(path(order.purchaseUrl), input);
    expect(second.status).toBe(202);
    expect(second.headers.get("payment-required")).toBeNull();
    expect(second.headers.get("payment-response")).toBe(receipt);
    expect(orderStatusSchema.parse(await second.json()).orderId).toBe(order.orderId);
    expect(calls.verify).toBe(1);
    expect(calls.settle).toBe(1);
  });

  it("HEAD and OPTIONS never invoke payment coordination", async () => {
    const order = await create();
    for (const method of ["HEAD", "OPTIONS", "GET"]) {
      const response = await request(path(order.purchaseUrl), undefined, {}, method);
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("POST");
      expect(response.headers.get("payment-required")).toBeNull();
    }
    // HEAD on the read routes is refused too, and names the method they do accept.
    for (const target of [path(order.statusUrl), path(order.resultUrl), `/api/runs/${input.runId}`]) {
      const response = await request(target, undefined, {}, "HEAD");
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET");
    }
    expect(calls).toEqual({ verify: 0, settle: 0, reconcile: 0 });
    expect(await counts()).toMatchObject({ payments: 0, settled: 0, outbox: 0 });
  });
});

describe("local authentication and untrusted HTTP boundaries", () => {
  it("stores only credential hashes and refuses missing/invalid credentials before revealing orders or results", async () => {
    const order = await create();
    for (const suffix of ["", "/result", "/purchase"]) {
      const response = await fetch(`${base}/api/orders/${order.orderId}${suffix}`, suffix === "/purchase" ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) } : {});
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: "unauthorized" });
    }
    const wrong = await request(path(order.statusUrl), undefined, { authorization: `Bearer f402_buyer_${"9".repeat(64)}` });
    expect(wrong.status).toBe(401);
    const sessions = await pool.query("SELECT token_hash, role FROM app.local_sessions");
    expect(sessions.rows[0]).toEqual({ token_hash: createHash("sha256").update(buyerToken).digest("hex"), role: "buyer" });
    expect(output.includes(buyerToken)).toBe(false);
  });

  it("creates/revokes an HttpOnly strict operator cookie and restricts run creation to it", async () => {
    await completeRun(pool, input.runId, "ABANDONED");
    const runBody = { paymentMode: "simulated", fixtureHash: DATASET_SHA256 };
    expect((await request("/api/runs", runBody)).status).toBe(401);
    const login = await fetch(`${base}/api/session`, { method: "POST", headers: { origin: base, "content-type": "application/json" }, body: JSON.stringify({ code: bootstrapCode }) });
    expect(login.status).toBe(201);
    const setCookie = login.headers.get("set-cookie")!;
    expect(setCookie.includes("HttpOnly")).toBe(true);
    expect(setCookie.includes("SameSite=Strict")).toBe(true);
    const cookie = setCookie.split(";")[0]!;
    const created = await fetch(`${base}/api/runs`, { method: "POST", headers: { cookie, origin: base, "content-type": "application/json" }, body: JSON.stringify(runBody) });
    expect(created.status).toBe(201);
    expect((await created.json() as { runId?: unknown }).runId).toBeTypeOf("string");
    expect((await fetch(`${base}/api/session`, { method: "DELETE", headers: { cookie, origin: base } })).status).toBe(204);
    expect((await fetch(`${base}/api/runs`, { method: "POST", headers: { cookie, origin: base, "content-type": "application/json" }, body: JSON.stringify(runBody) })).status).toBe(401);
    expect(output.includes(bootstrapCode)).toBe(false);
    expect(output.includes(cookie)).toBe(false);
  });

  it("lets the lab:run operator flow create the active simulated run, then report that same run, through the real routes", async () => {
    await completeRun(pool, input.runId, "ABANDONED");
    const created = await createSimulatedRun({ origin: base, code: bootstrapCode, fixtureHash: fixtureHash() });
    expect(created).toMatchObject({ kind: "created", runId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
    const again = await createSimulatedRun({ origin: base, code: bootstrapCode, fixtureHash: fixtureHash() });
    expect(again).toEqual({ kind: "active", runId: (created as { runId: string }).runId });
    // Both sessions were revoked again, and a wrong code is refused without creating anything.
    const sessions = await pool.query("SELECT count(*)::int AS n FROM app.local_sessions WHERE role = 'operator'");
    expect(sessions.rows[0].n).toBe(0);
    expect(await createSimulatedRun({ origin: base, code: "0".repeat(32), fixtureHash: fixtureHash() })).toEqual({ kind: "failed", reason: "login_refused" });
    const runs = await pool.query("SELECT count(*)::int AS n FROM app.demo_runs WHERE state = 'ACTIVE'");
    expect(runs.rows[0].n).toBe(1);
    expect(output.includes(bootstrapCode)).toBe(false);
  });

  it("requires the browser Origin for bootstrap even when an Authorization header is present", async () => {
    const host = new URL(base).host;
    const body = { code: bootstrapCode };
    // rawPost always sends the buyer's real bearer credential; neither it nor a junk value exempts bootstrap.
    expect(await rawPost("/api/session", body, { host })).toBe(403);
    expect(await rawPost("/api/session", body, { host, authorization: "junk" })).toBe(403);
    const sessions = await pool.query("SELECT count(*)::int AS n FROM app.local_sessions WHERE role = 'operator'");
    expect(sessions.rows[0].n).toBe(0);
    expect(await rawPost("/api/session", body, { host, origin: base })).toBe(201);
  });

  it("rate-limits bootstrap attempts without exposing submitted credentials", async () => {
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const response = await fetch(`${base}/api/session`, { method: "POST", headers: { origin: base, "content-type": "application/json" }, body: JSON.stringify({ code: "invalid" }) });
      expect(response.status).toBe(attempt < 5 ? 401 : 429);
    }
  });

  it("rejects hostile Host/Origin, non-JSON input and over-limit bodies before creating an order", async () => {
    // Fetch fixes Host to its target; use a real HTTP request to exercise hostile authority input.
    expect(await rawPost("/api/orders", input, { host: "attacker.invalid", "idempotency-key": "purchase-key-0001" })).toBe(400);
    expect((await request("/api/orders", input, { origin: "https://attacker.invalid", "idempotency-key": "purchase-key-0001" })).status).toBe(403);
    expect((await request("/api/orders", input, { "content-type": "text/plain", "idempotency-key": "purchase-key-0001" })).status).toBe(400);
    // A valid body made larger than the 16 KiB limit with whitespace alone is refused for its size.
    const padded = JSON.stringify(input).replace("{", `{${" ".repeat(17_000)}`);
    expect(Buffer.byteLength(padded)).toBeGreaterThan(16 * 1024);
    expect(await rawPost("/api/orders", padded, { host: new URL(base).host, "idempotency-key": "purchase-key-0001" })).toBe(400);
    expect(await counts()).toMatchObject({ orders: 0, payments: 0, outbox: 0 });
    // The same input under the limit is accepted, so the refusal above was the size limit.
    expect(await rawPost("/api/orders", JSON.stringify(input), { host: new URL(base).host, "idempotency-key": "purchase-key-0001" })).toBe(201);
  });
});
