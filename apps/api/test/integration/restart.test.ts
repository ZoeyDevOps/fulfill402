import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { DATASET_SHA256, type OrderInput } from "@fulfill402/contracts";
import { createPool, createRun } from "@fulfill402/db";
import { createMigratedTestDatabase, waitFor, type TestDatabase } from "@fulfill402/db/testing";
import { createSimulatedAdapter, createSimulatedAuthorization } from "@fulfill402/payments";
import { secretFiles, startService, type ServiceProcess } from "@fulfill402/runtime/testing";
import { journalEntryCount } from "../../../buyer/src/state.ts";
import { PurchaseService, type PurchaseHooks } from "../../src/purchase.ts";

const API_MAIN = fileURLToPath(new URL("../../src/main.ts", import.meta.url));
const WORKER_MAIN = fileURLToPath(new URL("../../../worker/src/main.ts", import.meta.url));
const BUYER_MAIN = fileURLToPath(new URL("../../../buyer/src/main.ts", import.meta.url));
const GOLDEN = readFileSync(new URL("../../../../fixtures/expected-report.json", import.meta.url), "utf8");
const GOLDEN_SHA = readFileSync(new URL("../../../../fixtures/expected-report.sha256", import.meta.url), "utf8").trim().split(/\s+/)[0]!;
const BUYER_TOKEN = `f402_buyer_${"3a".repeat(32)}`;
const running: ServiceProcess[] = [];
const scratch = mkdtempSync(join(tmpdir(), "f402-restart-"));
let db: TestDatabase | undefined;

afterAll(async () => {
  for (const service of running) if (service.child.exitCode === null && service.child.signalCode === null) await service.stop("SIGKILL");
  await db?.drop();
  rmSync(scratch, { recursive: true, force: true });
});

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>(resolve => server.close(() => resolve()));
  return port;
}

describe("T11/D7: restarting the API, worker and buyer processes with retained volumes", () => {
  it("preserves the order, buyer journal, payment and stored result, and recovers a lost admission in the new API process (T19)", async () => {
    db = await createMigratedTestDatabase();
    const secrets = secretFiles({ runtime: db.runtime.password, buyer_token: BUYER_TOKEN, operator_code: "4b".repeat(16) });
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const stateDir = join(scratch, "buyer-state");
    const dbEnv = { DB_HOST: db.runtime.host, DB_PORT: String(db.runtime.port), DB_NAME: db.database, DB_USER: db.runtime.user,
      DB_PASSWORD_FILE: secrets.path("runtime"), LOG_LEVEL: "info" };
    const apiEnv = { ...dbEnv, API_HOST: "127.0.0.1", API_PORT: String(port), API_PUBLIC_ORIGIN: origin,
      BUYER_API_TOKEN_FILE: secrets.path("buyer_token"), OPERATOR_BOOTSTRAP_CODE_FILE: secrets.path("operator_code") };
    const workerEnv = { ...dbEnv, WORKER_STATUS_FILE: join(scratch, "worker-status.json") };
    const buyerEnv = { BUYER_STATE_DIR: stateDir, BUYER_API_BASE_URL: origin, BUYER_API_TOKEN_FILE: secrets.path("buyer_token"), LOG_LEVEL: "info" };
    const pool = createPool(db.runtime, { applicationName: "t11-observer", max: 4 });
    try {
      const run = await createRun(pool, { paymentMode: "simulated", fixtureHash: DATASET_SHA256 });
      const input: OrderInput = { runId: run.runId, jobType: "csv-report-v1", datasetVersion: "synthetic-sales-v1", fixtureHash: DATASET_SHA256 };

      // T19: an earlier API process settled in the simulator journal and lost its admission write.
      const hooks: PurchaseHooks = { beforeAdmissionCommit: () => { throw new Error("admission write lost"); } };
      const earlier = new PurchaseService({ pool, adapter: createSimulatedAdapter(pool), publicOrigin: origin, hooks });
      const lost = (await earlier.create(input, "t11-lost-admission-0001")).body;
      await earlier.purchase(lost.orderId, input, createSimulatedAuthorization(lost.quote));

      const state = async (orderId: string) => (await pool.query<{ state: string }>("SELECT state FROM app.orders WHERE id=$1", [orderId])).rows[0]!.state;
      expect(await state(lost.orderId)).toBe("PAYMENT_UNRESOLVED");

      const startAll = async () => {
        const api = startService(API_MAIN, apiEnv);
        const worker = startService(WORKER_MAIN, workerEnv);
        running.push(api, worker);
        await Promise.all([api.waitForEvent("api_ready", 30_000), worker.waitForEvent("worker_ready", 30_000)]);
        return { api, worker };
      };
      const buy = async () => {
        const buyer = startService(BUYER_MAIN, buyerEnv, ["purchase", "--run", run.runId]);
        running.push(buyer);
        const exit = await buyer.exited;
        expect(exit, buyer.output()).toEqual({ code: 0, signal: null });
        return { pid: buyer.child.pid, result: JSON.parse(buyer.output().split(/\r?\n/).find(line => line.startsWith("{"))!) as Record<string, unknown> };
      };
      const read = async (orderId: string) => {
        const response = await fetch(`${origin}/api/orders/${orderId}/result`, { headers: { Authorization: `Bearer ${BUYER_TOKEN}` } });
        return { status: response.status, etag: response.headers.get("etag"), body: await response.text() };
      };
      const snapshot = async (orderId: string) => (await pool.query(
        `SELECT o.state, o.current_generation, o.created_at, o.completed_at, p.id AS payment_id, p.state AS payment_state, p.nonce,
           p.simulated_receipt_id, p.confirmed_at, r.sha256, r.byte_length, r.generation, r.created_at AS result_created_at,
           (SELECT string_agg(a.generation || ':' || a.state, ',' ORDER BY a.generation) FROM app.job_attempts a WHERE a.order_id = o.id) AS attempts
         FROM app.orders o JOIN app.payments p ON p.order_id = o.id LEFT JOIN app.results r ON r.order_id = o.id WHERE o.id = $1`, [orderId])).rows[0];
      const totals = async () => (await pool.query(
        `SELECT (SELECT count(*)::int FROM app.payments) AS payments, (SELECT count(*)::int FROM app.simulated_settlements) AS settlements,
           (SELECT count(*)::int FROM app.results) AS results, (SELECT count(*)::int FROM app.orders) AS orders`)).rows[0];

      // First lifetime: the new API process's startup pass admits the lost order; the buyer purchases once.
      const first = await startAll();
      await waitFor(async () => (await state(lost.orderId)) === "COMPLETED", "the recovered admission to complete", 60_000);
      const bought = await buy();
      expect(bought.result).toMatchObject({ state: "admitted", paymentState: "SETTLED", recovered: false });
      const orderId = bought.result["orderId"] as string;
      await waitFor(async () => (await state(orderId)) === "COMPLETED", "the purchased order to complete", 60_000);
      const before = { order: await snapshot(orderId), lost: await snapshot(lost.orderId), totals: await totals(), journal: journalEntryCount(stateDir),
        result: await read(orderId), lostResult: await read(lost.orderId) };
      expect(before.result).toEqual({ status: 200, etag: `"sha256-${GOLDEN_SHA}"`, body: GOLDEN });
      expect(before.lostResult).toEqual(before.result);
      expect(before.totals).toEqual({ payments: 2, settlements: 2, results: 2, orders: 2 });

      // Stop both services (the Postgres database and the buyer state directory are the retained volumes).
      await first.api.stop();
      await first.worker.stop();
      const second = await startAll();
      expect(second.api.child.pid).not.toBe(first.api.child.pid);
      expect(second.worker.child.pid).not.toBe(first.worker.child.pid);

      // A new buyer process resumes its retained journal: the same order, no new authorization or payment.
      const again = await buy();
      expect(again.pid).not.toBe(bought.pid);
      expect(again.result).toMatchObject({ orderId, paymentState: "SETTLED", executionState: "COMPLETED", recovered: true });
      const after = { order: await snapshot(orderId), lost: await snapshot(lost.orderId), totals: await totals(), journal: journalEntryCount(stateDir),
        result: await read(orderId), lostResult: await read(lost.orderId) };
      expect(after).toEqual(before);
      expect(after.order).toMatchObject({ state: "COMPLETED", payment_state: "SETTLED", sha256: GOLDEN_SHA, attempts: "1:SUCCEEDED" });
    } finally {
      await pool.end();
    }
  }, 180_000);
});
