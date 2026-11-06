import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";
import { DATASET_SHA256 } from "@fulfill402/contracts";
import { createPool, createRun } from "@fulfill402/db";
import { createMigratedTestDatabase, type TestDatabase } from "@fulfill402/db/testing";
import { REPO_ROOT } from "@fulfill402/runtime";
import { secretFiles, startService, type ServiceProcess } from "@fulfill402/runtime/testing";

/**
 * M5 review round 2, finding 1: arming F2 from the page used to leave the command PENDING while the buyer made
 * an ordinary purchase, so the required UI-triggered scenario was never actually exercised. This spec is the
 * browser regression: the operator arms F2 in the page, the local buyer follows that instruction, and the same
 * journaled authorization is submitted twice — with exactly one order, one settlement and one report.
 *
 * It owns its database and run, so it cannot disturb the F3/F4 scenario in dashboard.spec.ts.
 */
const API_MAIN = join(REPO_ROOT, "apps/api/src/main.ts");
const WORKER_MAIN = join(REPO_ROOT, "apps/worker/src/main.ts");
const BUYER_MAIN = join(REPO_ROOT, "apps/buyer/src/main.ts");
const SHOTS = join(REPO_ROOT, "docs/evidence/m5");
const BUYER_TOKEN = `f402_buyer_${"7c".repeat(32)}`;
const OPERATOR_CODE = "6b".repeat(16);

test.describe.configure({ mode: "serial" });
test.skip(!process.env["F402_TEST_ADMIN_URL"], "needs F402_TEST_ADMIN_URL (a disposable PostgreSQL 17 admin connection)");

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>(done => server.close(() => done()));
  return port;
}

let db: TestDatabase;
let pool: ReturnType<typeof createPool>;
let origin: string;
let runId: string;
let api: ServiceProcess;
let worker: ServiceProcess;
let follower: ServiceProcess;
const scratch = mkdtempSync(join(tmpdir(), "f402-m5-f2-"));
const secrets: string[] = [BUYER_TOKEN, OPERATOR_CODE];

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  db = await createMigratedTestDatabase();
  secrets.push(db.runtime.password);
  const files = secretFiles({ runtime: db.runtime.password, buyer_token: BUYER_TOKEN, operator_code: OPERATOR_CODE });
  const port = await freePort();
  origin = `http://127.0.0.1:${port}`;
  const dbEnv = { DB_HOST: db.runtime.host, DB_PORT: String(db.runtime.port), DB_NAME: db.database, DB_USER: db.runtime.user,
    DB_PASSWORD_FILE: files.path("runtime"), LOG_LEVEL: "info", LAB_CONTROLS_ENABLED: "1", LAB_BARRIER_TIMEOUT_MS: "20000" };
  pool = createPool(db.runtime, { applicationName: "m5-f2-e2e", max: 4 });
  runId = (await createRun(pool, { paymentMode: "simulated", fixtureHash: DATASET_SHA256 })).runId;
  api = startService(API_MAIN, { ...dbEnv, API_HOST: "127.0.0.1", API_PORT: String(port), API_PUBLIC_ORIGIN: origin,
    BUYER_API_TOKEN_FILE: files.path("buyer_token"), OPERATOR_BOOTSTRAP_CODE_FILE: files.path("operator_code") });
  worker = startService(WORKER_MAIN, { ...dbEnv, WORKER_STATUS_FILE: join(scratch, "worker-status.json") });
  await Promise.all([api.waitForEvent("api_ready", 30_000), worker.waitForEvent("worker_ready", 30_000)]);
  follower = startService(BUYER_MAIN, { BUYER_STATE_DIR: join(scratch, "buyer"), BUYER_API_BASE_URL: origin,
    BUYER_API_TOKEN_FILE: files.path("buyer_token"), LOG_LEVEL: "info" }, ["follow", "--run", runId]);
  await follower.waitForEvent("buyer_following", 30_000);
});

test.afterAll(async () => {
  for (const service of [api, worker, follower]) if (service && service.child.exitCode === null && service.child.signalCode === null) await service.stop("SIGKILL");
  await pool?.end();
  await db?.drop();
  rmSync(scratch, { recursive: true, force: true });
});

const control = (page: Page, id: string) => page.getByTestId(`control-${id}`).getByRole("button");

test("operator arms F2 and the buyer submits its one authorization twice", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`${origin}/`);
  await page.getByLabel("Local bootstrap code (from lab:init)").fill(OPERATOR_CODE);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByTestId("connection")).toHaveText(/^Connected; last event \d+$/);

  await expect(control(page, "F2")).toBeEnabled();
  await control(page, "F2").click();
  await expect(page.getByTestId("control-message")).toHaveText("F2: accepted by the API.");
  // The buyer polls every 250 ms, so the armed frame is short-lived; the durable facts are asserted below.
  await page.screenshot({ path: join(SHOTS, "06-f2-armed.png"), fullPage: true });

  // The buyer follows the armed instruction: it submits the same authorization twice, at the same time.
  const finished = await follower.waitForEvent("buyer_purchase_finished", 45_000);
  expect(finished["copies"]).toBe(2);
  expect(finished["sameOrder"]).toBe(true);

  await expect(page.getByTestId("reason-F2")).toHaveText("Available now.", { timeout: 20_000 });
  await expect(page.getByTestId("payment-card")).toContainText("Settled (simulated settlement)");
  await expect(page.getByTestId("payment-card")).toContainText("Simulated payment — not a blockchain transaction");
  await expect(page.getByTestId("result-pane")).toContainText(readFileSync(join(REPO_ROOT, "fixtures/expected-report.sha256"), "utf8").trim().split(/\s+/)[0]!, { timeout: 60_000 });
  await page.screenshot({ path: join(SHOTS, "07-f2-one-order.png"), fullPage: true });

  // Two submissions of one authorization, observed in committed state: one order, one settlement, one report.
  const counted = (await pool.query<{ orders: number; payments: number; settled: number; reports: number; attempts: number }>(
    `SELECT (SELECT count(*)::int FROM app.orders WHERE run_id = $1) AS orders,
            (SELECT count(*)::int FROM app.payments p JOIN app.orders o ON o.id = p.order_id WHERE o.run_id = $1) AS payments,
            (SELECT count(*)::int FROM app.payments p JOIN app.orders o ON o.id = p.order_id WHERE o.run_id = $1 AND p.state = 'SETTLED') AS settled,
            (SELECT count(*)::int FROM app.results r JOIN app.orders o ON o.id = r.order_id WHERE o.run_id = $1) AS reports,
            (SELECT count(*)::int FROM app.job_attempts a JOIN app.orders o ON o.id = a.order_id WHERE o.run_id = $1) AS attempts`,
    [runId])).rows[0]!;
  expect(counted.orders).toBe(1);
  expect(counted.payments).toBe(1);
  expect(counted.settled).toBe(1);
  expect(counted.reports).toBe(1);
  // Two submissions, one execution attempt: the second copy must be admitted to the same binding, never
  // queued as a second job (M4's F2 evidence records the same shape: copies SETTLED, "attempts": "1:SUCCEEDED").
  expect(counted.attempts).toBe(1);

  const state = await pool.query<{ state: string }>("SELECT state FROM app.lab_commands WHERE run_id = $1 AND command = 'duplicate_purchase'", [runId]);
  expect(state.rows.map(row => row.state)).toEqual(["APPLIED"]);

  const content = await page.content();
  for (const secret of secrets) expect(content.includes(secret), "a secret reached the page").toBe(false);
  test.info().attach("f2", { contentType: "application/json", body: JSON.stringify({ ...counted, copies: finished["copies"], sameOrder: finished["sameOrder"] }) });
});
