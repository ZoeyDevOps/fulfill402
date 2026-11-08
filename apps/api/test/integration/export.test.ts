import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { DATASET_SHA256, TRACE_SCHEMA_VERSION, validateTrace, type TraceFile } from "@fulfill402/contracts";
import { createPool, createRun, withRunTransaction } from "@fulfill402/db";
import { createMigratedTestDatabase, type TestDatabase } from "@fulfill402/db/testing";
import { createSimulatedAdapter } from "@fulfill402/payments";
import { createLogger } from "@fulfill402/runtime";
import { createApp } from "../../src/app.ts";
import { createAuth } from "../../src/auth.ts";

/**
 * M6 (ADR-066): GET /api/runs/:id/export — the operator's sanitized fulfill402.trace.v1 file. Secrets
 * are seeded straight into committed event rows (bypassing the write-side guard, as a future bug
 * would) and must not appear anywhere in the response; every refusal is the unknown-run 404.
 */
const buyerToken = `f402_buyer_${"3a".repeat(32)}`;
/** References must use the shapes the writer emits (ADR-068), even in a fixture that bypasses the guard. */
const ORDER_ID = "c4a1d2e3-0000-4000-8000-000000000001";
const SEEDED_PAYMENT_ID = "c4a1d2e3-0000-4000-8000-000000000002";
const bootstrapCode = "4b".repeat(16);
const dist = mkdtempSync(join(tmpdir(), "f402-m6-export-"));
writeFileSync(join(dist, "index.html"), "<!doctype html><title>export tests</title>");
let db: TestDatabase;
let pool: ReturnType<typeof createPool>;
let server: Server;
let base: string;
let runId: string;
let cookie: string;

/** Obvious secrets of every kind docs/06 names, seeded under unlisted keys, under allowlisted keys and nested. */
const SEEDED = {
  signature: `0x${"ab".repeat(65)}`,
  bearer: `Bearer ${buyerToken}`,
  cookie: `f402_session=f402_session_${"cd".repeat(32)}`,
  privateKey: `0x${"ef".repeat(32)}`,
  rpcUrl: "https://base-sepolia.g.example.invalid/v2/PRIVATEPROJECTKEY",
  windowsPath: "C:\\Users\\operator\\fulfill402\\.local\\lab\\secrets",
  posixPath: "/home/operator/fulfill402/.local/buyer/journal.json",
  bootstrap: bootstrapCode,
  pem: "-----BEGIN PRIVATE KEY-----",
};

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, "127.0.0.1", resolve));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  return port;
}

beforeEach(async () => {
  db = await createMigratedTestDatabase();
  pool = createPool(db.runtime, { applicationName: "m6-export-tests", max: 6 });
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const auth = await createAuth(pool, { publicOrigin: base, buyerToken, operatorBootstrapCode: bootstrapCode });
  const app = createApp({ health: async () => { throw new Error("not used"); }, webDistDir: dist, logger: createLogger("m6-export-tests", "error"),
    purchase: { pool, adapter: createSimulatedAdapter(pool), auth, publicOrigin: base } });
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

/** Inserts a committed event row directly, as the administrative role, past the application's guard. */
async function seedRow(payload: Record<string, unknown>, entityId = SEEDED_PAYMENT_ID): Promise<void> {
  const client = new pg.Client({ ...db.admin, application_name: "m6-export-seed" });
  await client.connect();
  try {
    await client.query("INSERT INTO app.events (run_id, event_type, entity_type, entity_id, actor, safe_payload) VALUES ($1, 'payment.unresolved', 'payment', $2, 'api', $3::jsonb)",
      [runId, entityId, JSON.stringify(payload)]);
  } finally {
    await client.end();
  }
}

const exportOf = (headers: Record<string, string>, id = runId) => fetch(`${base}/api/runs/${id}/export`, { headers });

/** Status, body and every header except the per-response date: what a caller can tell apart. */
async function observable(response: Response): Promise<{ status: number; body: string; headers: [string, string][] }> {
  return { status: response.status, body: await response.text(), headers: [...response.headers.entries()].filter(([name]) => name !== "date").sort() };
}

describe("M6 trace export", () => {
  it("exports the committed events in seq order through the shared allowlist; no seeded secret appears anywhere", async () => {
    await withRunTransaction(pool, runId, tx => tx.appendEvent({ eventType: "order.admitted", entityType: "order", entityId: ORDER_ID, actor: "api",
      data: { paymentState: "SETTLED", executionState: "QUEUED", generation: 1 } }));
    await seedRow({ paymentSig: SEEDED.signature, sessionValue: SEEDED.cookie, facilitatorEndpoint: SEEDED.rpcUrl, statePath: SEEDED.windowsPath,
      operatorCode: SEEDED.bootstrap, detail: { privateKey: SEEDED.privateKey, pem: SEEDED.pem }, paymentState: "UNRESOLVED" });
    await seedRow({ reason: SEEDED.bearer, owner: SEEDED.posixPath, checkpoint: SEEDED.rpcUrl, outcome: SEEDED.windowsPath, generation: 2 });
    await seedRow({ reason: SEEDED.signature, final: true });
    await withRunTransaction(pool, runId, tx => tx.appendEvent({ eventType: "result.published", entityType: "result", entityId: ORDER_ID, actor: "worker",
      data: { generation: 1, byteLength: 812 } }));

    const response = await exportOf({ Cookie: cookie });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const text = await response.text();
    for (const [name, secret] of Object.entries(SEEDED)) expect(text.includes(secret), `${name} reached the export`).toBe(false);
    for (const fragment of ["f402_", "Bearer", "PRIVATEPROJECTKEY", "\\\\", "/home/", "BEGIN", "paymentSig", "sessionValue", "facilitatorEndpoint", "statePath", "operatorCode", "privateKey"]) {
      expect(text.includes(fragment), `${fragment} reached the export`).toBe(false);
    }
    expect(text.includes(cookie.split("=")[1]!)).toBe(false);

    const trace = JSON.parse(text) as TraceFile;
    expect(validateTrace(trace, { runId, text })).toMatchObject({ ok: true });
    expect(trace).toMatchObject({ schemaVersion: TRACE_SCHEMA_VERSION, runId, paymentMode: "simulated", simulated: true, runState: "ACTIVE", eventCount: 6, lastSeq: 6 });
    expect(trace.events.map(event => [event.seq, event.eventType])).toEqual([[1, "run.started"], [2, "order.admitted"], [3, "payment.unresolved"],
      [4, "payment.unresolved"], [5, "payment.unresolved"], [6, "result.published"]]);
    expect(trace.events[1]!.data).toEqual({ paymentState: "SETTLED", executionState: "QUEUED", generation: 1 });
    // Unlisted keys and non-token values are withheld and counted; a tripwire hit withholds the whole payload.
    expect(trace.events[2]).toMatchObject({ data: { paymentState: "UNRESOLVED" }, omittedFields: 6 });
    expect(trace.events[3]).toMatchObject({ data: { generation: 2 }, omittedFields: 4 });
    expect(trace.events[4]).toMatchObject({ data: {}, omittedFields: 2 });
    // The same committed state exports the same bytes.
    expect(await (await exportOf({ Cookie: cookie })).text()).toBe(text);
  });

  it("refuses the whole export when a committed event carries a credential-shaped reference", async () => {
    // The entity fields are copied unchanged and are outside the data allowlist (ADR-068), so a row
    // that bypassed the write guard must not be exported: the answer is a refusal, never the value.
    const token = `ghp_${"A1b2C3d4E5".repeat(4)}`;
    await seedRow({ paymentState: "UNRESOLVED" }, token);
    const response = await exportOf({ Cookie: cookie });
    expect(response.status).toBe(500);
    const text = await response.text();
    expect(text).not.toContain("ghp_");
    expect(JSON.parse(text)).toEqual({ error: "internal" });
  });

  it("answers missing, foreign and stale credentials exactly as it answers an unknown run", async () => {
    const unknownRun = "00000000-0000-4000-8000-000000000000";
    const notFound = await observable(await exportOf({ Cookie: cookie }, unknownRun));
    expect(notFound.status).toBe(404);
    expect(JSON.parse(notFound.body)).toEqual({ error: "not_found" });

    const refusals = {
      noCredential: await observable(await exportOf({})),
      buyerBearer: await observable(await exportOf({ Authorization: `Bearer ${buyerToken}` })),
      buyerBearerUnknownRun: await observable(await exportOf({ Authorization: `Bearer ${buyerToken}` }, unknownRun)),
      forgedSession: await observable(await exportOf({ Cookie: `f402_session=f402_session_${"0".repeat(64)}` })),
      malformedRunId: await observable(await exportOf({ Cookie: cookie }, "not-a-run")),
    };
    const revoke = await fetch(`${base}/api/session`, { method: "DELETE", headers: { Cookie: cookie, Origin: base } });
    expect(revoke.status).toBe(204);
    const revokedSession = await observable(await exportOf({ Cookie: cookie }));
    for (const [name, refusal] of Object.entries({ ...refusals, revokedSession })) expect(refusal, name).toEqual(notFound);

    // HEAD and other methods are refused without consulting auth or the run.
    expect((await fetch(`${base}/api/runs/${runId}/export`, { method: "HEAD" })).status).toBe(405);
    expect((await fetch(`${base}/api/runs/${unknownRun}/export`, { method: "POST" })).status).toBe(405);
  });
});
