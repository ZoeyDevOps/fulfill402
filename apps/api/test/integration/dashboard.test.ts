import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest, type Server } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { DATASET_SHA256, type DashboardSnapshot, type DisplayEvent, type OrderInput, type OrderStatus } from "@fulfill402/contracts";
import { createPool, createRun, withRunTransaction } from "@fulfill402/db";
import { createMigratedTestDatabase, waitFor, type TestDatabase } from "@fulfill402/db/testing";
import { createSimulatedAdapter, createSimulatedAuthorization } from "@fulfill402/payments";
import { createLogger } from "@fulfill402/runtime";
import { createApp } from "../../src/app.ts";
import { createAuth } from "../../src/auth.ts";
import { createStreamRegistry, type StreamRegistry } from "../../src/dashboard.ts";

/** M5: the operator dashboard snapshot and the run's SSE stream with Last-Event-ID resume (ADR-056, ADR-057). */
const buyerToken = `f402_buyer_${"7e".repeat(32)}`;
const bootstrapCode = "8f".repeat(16);
const dist = mkdtempSync(join(tmpdir(), "f402-m5-api-"));
writeFileSync(join(dist, "index.html"), "<!doctype html><title>dashboard tests</title>");
let db: TestDatabase;
let pool: ReturnType<typeof createPool>;
let server: Server;
let base: string;
let runId: string;
let cookie: string;
let streams: StreamRegistry;

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, "127.0.0.1", resolve));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  return port;
}

beforeEach(async () => {
  db = await createMigratedTestDatabase();
  pool = createPool(db.runtime, { applicationName: "m5-dashboard-tests", max: 10 });
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const auth = await createAuth(pool, { publicOrigin: base, buyerToken, operatorBootstrapCode: bootstrapCode });
  const logger = createLogger("m5-dashboard-tests", "error");
  streams = createStreamRegistry();
  const app = createApp({
    health: async () => { throw new Error("not used"); }, webDistDir: dist, logger,
    purchase: { pool, adapter: createSimulatedAdapter(pool), auth, publicOrigin: base, dashboard: { pollMs: 25, keepAliveMs: 200, streams },
      lab: { pool, auth, settings: { enabled: true, barrierTimeoutMs: 20_000 }, logger } },
  });
  server = app.listen(port, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  runId = (await createRun(pool, { paymentMode: "simulated", fixtureHash: DATASET_SHA256 })).runId;
  const session = await fetch(`${base}/api/session`, { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ code: bootstrapCode }) });
  expect(session.status).toBe(201);
  cookie = session.headers.get("set-cookie")!.split(";")[0]!;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  await pool.end();
  await db.drop();
});
afterAll(() => rmSync(dist, { recursive: true, force: true }));

const append = (data: Record<string, unknown>) => withRunTransaction(pool, runId, tx =>
  tx.appendEvent({ eventType: "payment.unresolved", entityType: "payment", entityId: "pay-1", actor: "api", data: data as never }));

/** Reads SSE frames until `count` timeline events arrived (or the deadline), then aborts the connection. */
async function stream(headers: Record<string, string>, count: number, query = "", onOpen?: () => Promise<unknown>): Promise<{ status: number; type: string | null; ids: string[]; events: DisplayEvent[] }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  const response = await fetch(`${base}/api/runs/${runId}/events${query}`, { headers, signal: controller.signal });
  const out = { status: response.status, type: response.headers.get("content-type"), ids: [] as string[], events: [] as DisplayEvent[] };
  if (response.status !== 200) { clearTimeout(timer); await response.body?.cancel(); return out; }
  await onOpen?.();
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    while (out.events.length < count) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      let end: number;
      while ((end = buffer.indexOf("\n\n")) >= 0) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const id = /^id: (.*)$/m.exec(frame)?.[1];
        const data = /^data: (.*)$/m.exec(frame)?.[1];
        if (id && data) { out.ids.push(id); out.events.push(JSON.parse(data) as DisplayEvent); }
      }
    }
  } catch { /* aborted at the deadline */ }
  clearTimeout(timer);
  controller.abort();
  return out;
}

function rawGet(path: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(`${base}${path}`, { headers }, res => { res.resume(); resolve(res.statusCode ?? 0); });
    req.on("error", reject);
    req.end();
  });
}

const input = (): OrderInput => ({ runId, jobType: "csv-report-v1", datasetVersion: "synthetic-sales-v1", fixtureHash: DATASET_SHA256 });
const asBuyer = (path: string, body: unknown, headers: Record<string, string> = {}) => fetch(`${base}${path}`, { method: "POST",
  headers: { authorization: `Bearer ${buyerToken}`, "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
const asOperator = (path: string) => fetch(`${base}/api/lab/runs/${runId}/${path}`, { method: "POST", headers: { cookie, origin: base, "content-type": "application/json" }, body: "{}" });
const snapshot = async () => (await (await fetch(`${base}/api/dashboard`, { headers: { cookie } })).json()) as DashboardSnapshot;
const createOrder = async () => (await (await asBuyer("/api/orders", input(), { "idempotency-key": "m5-dashboard-key-0001" })).json()) as OrderStatus;

describe("M5 operator dashboard surface", () => {
  it("reports an armed F1 response as held until the API records the drop, never lost before it", async () => {
    expect((await asOperator("scenarios/drop-response")).status).toBe(202);
    const order = await createOrder();
    const parked = asBuyer(`/api/orders/${order.orderId}/purchase`, input(), { "payment-signature": createSimulatedAuthorization(order.quote) })
      .then(() => "answered", () => "dropped");
    await waitFor(async () => (await snapshot()).order?.responseHold === "held", "the paid response to be held at its barrier");
    // Held: admission committed and paid, but nothing about the response is claimed lost.
    const held = await snapshot();
    expect(held.payment?.state).toBe("SETTLED");
    expect(held.lab?.dropUsed).toBe(true);
    await new Promise(done => setTimeout(done, 300));
    expect((await snapshot()).order?.responseHold).toBe("held");
    expect((await asOperator("checkpoints/after_admission_commit_before_http_response/release")).status).toBe(200);
    expect(await parked).toBe("dropped");
    await waitFor(async () => (await snapshot()).order?.responseHold === "dropped", "the API to record the dropped response");
  });

  it("keeps the buyer's instruction PENDING after the order, so an outage before the payment cannot lose it", async () => {
    const instruction = (headers: Record<string, string>) => fetch(`${base}/api/runs/${runId}/buyer-instruction`, { headers });
    const buyer = { authorization: `Bearer ${buyerToken}` };
    expect(await (await instruction(buyer)).json()).toEqual({ purchase: null });
    const armed = await asOperator("commands/purchase");
    expect(armed.status).toBe(202);
    const { commandId } = (await armed.json()) as { commandId: string };
    expect(await (await instruction(buyer)).json()).toEqual({ purchase: { commandId, duplicate: false } });
    expect((await instruction({ cookie })).status).toBe(401);
    expect((await instruction({})).status).toBe(401);
    expect((await fetch(`${base}/api/lab/runs/${runId}/commands/purchase`, { method: "POST",
      headers: { ...buyer, "content-type": "application/json" }, body: "{}" })).status).toBe(401);
    expect((await asOperator("commands/purchase")).status).toBe(409);
    const order = await createOrder();
    expect(order.orderId).toEqual(expect.any(String));
    // Review round 2, finding 2: the instruction must survive intent creation. Consuming it here left an
    // open order with no instruction and made re-arming fail with order_exists.
    expect(await (await instruction(buyer)).json()).toEqual({ purchase: { commandId, duplicate: false } });
    const row = await pool.query("SELECT state FROM app.lab_commands WHERE id = $1", [commandId]);
    expect(row.rows[0].state).toBe("PENDING");
    const applied = await pool.query("SELECT 1 FROM app.events WHERE run_id = $1 AND event_type = 'scenario.applied'", [runId]);
    expect(applied.rowCount).toBe(0);
    expect((await asOperator("commands/purchase")).status).toBe(409);
  });

  it("asks the buyer for exactly two submissions when F2 is armed", async () => {
    const buyer = { authorization: `Bearer ${buyerToken}` };
    const armed = await asOperator("scenarios/duplicate-purchase");
    expect(armed.status).toBe(202);
    const { commandId } = (await armed.json()) as { commandId: string };
    // Review round 2, finding 1: F2 used to sit PENDING while the buyer made an ordinary purchase.
    expect(await (await fetch(`${base}/api/runs/${runId}/buyer-instruction`, { headers: buyer })).json())
      .toEqual({ purchase: { commandId, duplicate: true } });
  });

  it("ends open streams at shutdown so server.close() completes, and refuses a stream while closing", async () => {
    const response = await fetch(`${base}/api/runs/${runId}/events`, { headers: { cookie } });
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    await reader.read();
    expect(streams.size).toBe(1);
    streams.closeAll();
    let done = false;
    for (let i = 0; i < 20 && !done; i++) done = (await reader.read()).done;
    expect(done).toBe(true);
    expect((await fetch(`${base}/api/runs/${runId}/events`, { headers: { cookie } })).status).toBe(503);
    const closed = await Promise.race([new Promise<string>(resolve => server.close(() => resolve("closed"))),
      new Promise<string>(resolve => setTimeout(() => resolve("pending"), 3000))]);
    expect(closed).toBe("closed");
    expect(streams.size).toBe(0);
  });


  it("serves a committed snapshot whose cursor is the highest visible seq; unknown stays null", async () => {
    await append({ paymentState: "UNRESOLVED" });
    const response = await fetch(`${base}/api/dashboard`, { headers: { cookie } });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const snapshot = (await response.json()) as DashboardSnapshot;
    expect(snapshot.run?.runId).toBe(runId);
    expect(snapshot.cursor).toBe(2);
    expect(snapshot.order).toBeNull();
    expect(snapshot.counters).toEqual({ logicalOrders: 0, authorizationsCreated: null, authorizationsBound: 0, creditedSettlements: 0, attempts: 0, publishedResults: 0 });
    expect(snapshot.worker.process).toEqual({ kind: "none" });
    expect(snapshot.lab).toEqual({ pending: [], dropUsed: false, parkedWorkerBarrier: null });
  });

  it("refuses the snapshot and the stream to the buyer, to no session, to a foreign Origin and to a foreign Host", async () => {
    const statuses: Record<string, number[]> = {};
    for (const path of ["/api/dashboard", `/api/runs/${runId}/events`]) {
      statuses[path] = [
        (await stream({ authorization: `Bearer ${buyerToken}` }, 0, "", undefined).catch(() => ({ status: -1 }))).status,
        await rawGet(path, { authorization: `Bearer ${buyerToken}` }),
        await rawGet(path, {}),
        await rawGet(path, { cookie, origin: "http://evil.example" }),
        await rawGet(path, { cookie, host: "evil.example:80" }),
      ];
    }
    for (const path of Object.keys(statuses)) expect(statuses[path]!.slice(1), path).toEqual([401, 401, 403, 400]);
    expect(statuses[`/api/runs/${runId}/events`]![0]).toBe(401);
    expect(await rawGet(`/api/runs/${runId}/events`, { cookie, "last-event-id": "-1" })).toBe(400);
    expect(await rawGet(`/api/runs/${runId}/events?afterSeq=abc`, { cookie })).toBe(400);
    expect(await rawGet("/api/runs/00000000-0000-4000-8000-000000000000/events", { cookie })).toBe(404);
  });

  it("streams committed events as SSE with id = seq and resumes after Last-Event-ID without replay or skip", async () => {
    await append({ paymentState: "UNRESOLVED" });
    const first = await stream({ cookie }, 2);
    expect(first.status).toBe(200);
    expect(first.type).toMatch(/^text\/event-stream/);
    expect(first.ids).toEqual(["1", "2"]);
    expect(first.events.map(event => event.eventType)).toEqual(["run.started", "payment.unresolved"]);

    // Reconnect from 1: the next frame is 2, never 1 again.
    const resumed = await stream({ cookie, "last-event-id": "1" }, 1);
    expect(resumed.ids).toEqual(["2"]);
    // Reconnect from the head, then commit a new event while connected: it arrives, nothing before it does.
    const tail = await stream({ cookie, "last-event-id": "2" }, 1, "", () => append({ paymentState: "UNRESOLVED", resumed: true }));
    expect(tail.ids).toEqual(["3"]);
    // Last-Event-ID wins over afterSeq.
    const precedence = await stream({ cookie, "last-event-id": "2" }, 1, "?afterSeq=0");
    expect(precedence.ids).toEqual(["3"]);
  });

  it("projects every streamed payload through the display allowlist", async () => {
    await append({ paymentState: "UNRESOLVED", unlistedDetail: "kept-out" });
    const { events } = await stream({ cookie }, 2);
    const event = events[1]!;
    expect(event.data).toEqual({ paymentState: "UNRESOLVED" });
    expect(event.omittedFields).toBe(1);
    expect(JSON.stringify(events)).not.toContain("kept-out");
    expect(Object.keys(event).sort()).toEqual(["actor", "correlationId", "data", "entityId", "entityType", "eventType", "omittedFields", "paymentMode", "runId", "seq", "timestamp"]);
  });
});
