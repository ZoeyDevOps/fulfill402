import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { DATASET_SHA256, toDisplayEvent, type DisplayEvent } from "@fulfill402/contracts";
import { createPool, createRun, readEvents } from "@fulfill402/db";
import { createMigratedTestDatabase, type TestDatabase } from "@fulfill402/db/testing";
import { REPO_ROOT } from "@fulfill402/runtime";
import { secretFiles, startService, type ServiceProcess } from "@fulfill402/runtime/testing";

/**
 * M5: the dashboard against real processes — the API with lab controls, the worker supervisor and the
 * buyer CLI — on a disposable PostgreSQL 17. The operator drives F3 and F4 only through the page; the
 * purchase is the buyer CLI's, because the dashboard never holds the buyer credential (docs/05).
 */
const API_MAIN = join(REPO_ROOT, "apps/api/src/main.ts");
const WORKER_MAIN = join(REPO_ROOT, "apps/worker/src/main.ts");
const BUYER_MAIN = join(REPO_ROOT, "apps/buyer/src/main.ts");
const SHOTS = join(REPO_ROOT, "docs/evidence/m5");
const GOLDEN_SHA = readFileSync(join(REPO_ROOT, "fixtures/expected-report.sha256"), "utf8").trim().split(/\s+/)[0]!;
const BUYER_TOKEN = `f402_buyer_${"9a".repeat(32)}`;
const OPERATOR_CODE = "4e".repeat(16);

test.describe.configure({ mode: "serial" });
test.skip(
  !process.env["F402_TEST_ADMIN_URL"],
  "needs F402_TEST_ADMIN_URL (a disposable PostgreSQL 17 admin connection)",
);

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((done) => server.close(() => done()));
  return port;
}

let db: TestDatabase;
let pool: ReturnType<typeof createPool>;
let origin: string;
let runId: string;
let api: ServiceProcess;
let worker: ServiceProcess;
let follower: ServiceProcess;
let apiEnv: Record<string, string>;
let buyerEnv: Record<string, string>;
const scratch = mkdtempSync(join(tmpdir(), "f402-m5-e2e-"));
const secrets: string[] = [BUYER_TOKEN, OPERATOR_CODE];

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  db = await createMigratedTestDatabase();
  secrets.push(db.runtime.password);
  const files = secretFiles({ runtime: db.runtime.password, buyer_token: BUYER_TOKEN, operator_code: OPERATOR_CODE });
  const port = await freePort();
  origin = `http://127.0.0.1:${port}`;
  const dbEnv = {
    DB_HOST: db.runtime.host,
    DB_PORT: String(db.runtime.port),
    DB_NAME: db.database,
    DB_USER: db.runtime.user,
    DB_PASSWORD_FILE: files.path("runtime"),
    LOG_LEVEL: "info",
    LAB_CONTROLS_ENABLED: "1",
    LAB_BARRIER_TIMEOUT_MS: "20000",
  };
  apiEnv = {
    ...dbEnv,
    API_HOST: "127.0.0.1",
    API_PORT: String(port),
    API_PUBLIC_ORIGIN: origin,
    BUYER_API_TOKEN_FILE: files.path("buyer_token"),
    OPERATOR_BOOTSTRAP_CODE_FILE: files.path("operator_code"),
  };
  buyerEnv = {
    BUYER_STATE_DIR: join(scratch, "buyer"),
    BUYER_API_BASE_URL: origin,
    BUYER_API_TOKEN_FILE: files.path("buyer_token"),
    LOG_LEVEL: "info",
  };
  pool = createPool(db.runtime, { applicationName: "m5-e2e", max: 4 });
  runId = (await createRun(pool, { paymentMode: "simulated", fixtureHash: DATASET_SHA256 })).runId;
  api = startService(API_MAIN, apiEnv);
  worker = startService(WORKER_MAIN, { ...dbEnv, WORKER_STATUS_FILE: join(scratch, "worker-status.json") });
  await Promise.all([api.waitForEvent("api_ready", 30_000), worker.waitForEvent("worker_ready", 30_000)]);
  // The lab's local buyer (ADR-061): a long-running service like the worker. It purchases only when the
  // operator instructs it from the page; the page never holds its credential.
  follower = startService(BUYER_MAIN, buyerEnv, ["follow", "--run", runId]);
  await follower.waitForEvent("buyer_following", 30_000);
});

test.afterAll(async () => {
  for (const service of [api, worker, follower])
    if (service && service.child.exitCode === null && service.child.signalCode === null) await service.stop("SIGKILL");
  await pool?.end();
  await db?.drop();
  rmSync(scratch, { recursive: true, force: true });
});

const control = (page: Page, id: string) => page.getByTestId(`control-${id}`).getByRole("button");
const shot = (page: Page, name: string) => page.screenshot({ path: join(SHOTS, name), fullPage: true });

async function timelineSeqs(page: Page): Promise<number[]> {
  return await page
    .locator(".timeline li")
    .evaluateAll((items) => items.map((item) => Number(item.getAttribute("data-seq"))));
}

test("operator arms F3, sees the kill, restarts with F4 and watches the recovery to the published result", async ({
  page,
}) => {
  const started = Date.now();
  const snapshots: string[] = [];
  const streamCursors: (string | null)[] = [];
  page.on("request", (request) => {
    if (/^\/api\/runs\/[^/]+\/events$/.test(new URL(request.url()).pathname))
      streamCursors.push(request.headers()["last-event-id"] ?? null);
  });
  page.on("response", async (response) => {
    if (new URL(response.url()).pathname === "/api/dashboard" && response.status() === 200)
      snapshots.push(await response.text().catch(() => ""));
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`${origin}/`);
  await expect(page.getByTestId("reason-F3")).toHaveText("Disabled: Sign in as the local operator first.");
  await expect(page.getByTestId("buyer-card")).toContainText("unknown");
  await page.getByLabel("Local bootstrap code (from lab:init)").fill(OPERATOR_CODE);
  await page.getByRole("button", { name: "Sign in" }).click();

  await expect(page.getByTestId("connection")).toHaveText(/^Connected; last event \d+$/);
  await expect(control(page, "BUY")).toBeEnabled();
  await expect(control(page, "F3")).toBeEnabled();
  await expect(control(page, "F4")).toBeDisabled();
  await expect(page.getByTestId("reason-F4")).toHaveText(
    "Disabled: Needs an exited worker child: arm F3 and let the supervisor record the child's exit first.",
  );
  await expect(page.getByTestId("evidence-counters")).toContainText(
    "Authorizations createdunknown — not reported to the API",
  );
  await expect(page.getByTestId("worker-card")).toContainText("unknown — no supervisor observation in this run");

  // M7 accessibility: the authenticated operator dashboard, at the same bar as the published replay — a
  // serious or critical axe finding fails the run; everything else is attached for reading.
  const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  await test.info().attach("dashboard-axe-violations", {
    contentType: "application/json",
    body: JSON.stringify(axe.violations, null, 2),
  });
  expect(
    axe.violations
      .filter((violation) => violation.impact === "serious" || violation.impact === "critical")
      .map((violation) => `${violation.id}: ${violation.help}`),
  ).toEqual([]);

  await shot(page, "01-before-arming.png");

  await control(page, "F3").click();
  await expect(page.getByTestId("control-message")).toHaveText("F3: accepted by the API.");
  await expect(page.getByTestId("reason-F3")).toHaveText(
    "Disabled: Armed: waiting for a worker child to park at worker_after_claim.",
  );

  // The purchase, through the page: the operator instructs the local buyer, which makes the run's one purchase.
  await control(page, "BUY").click();
  await expect(page.getByTestId("control-message")).toHaveText("BUY: accepted by the API.");
  const finished = await follower.waitForEvent("buyer_purchase_finished", 30_000);
  expect(finished["state"]).toBe("admitted");
  await expect(page.getByTestId("reason-BUY")).toHaveText(
    "Disabled: This run already has its order; the buyer recovers it on its own, and a pending instruction survives a restart. Nothing to instruct.",
  );
  await expect(page.getByTestId("worker-card")).toContainText(
    /Exited: child #1, (signal SIGKILL|exit code -?\d+), at worker_after_claim \(generation 1\)/,
    { timeout: 45_000 },
  );
  const killedAt = Date.now();
  await expect(page.getByTestId("payment-card")).toContainText("Settled (simulated settlement)");
  await expect(page.getByTestId("payment-card")).toContainText("Simulated payment — not a blockchain transaction");
  await expect(page.getByTestId("payment-card")).toContainText("simulated receipt ID, not a transaction hash");
  await expect(page.getByTestId("result-pane")).toContainText("Not published yet");
  await expect(page.getByTestId("reason-F3")).toHaveText(
    "Disabled: The worker child has exited; restart it with F4 first.",
  );
  await expect(control(page, "F4")).toBeEnabled();
  // The stream and the snapshot are separate reads of committed state; shoot once both show the exit.
  await expect(page.locator(".timeline li", { hasText: "worker.process_exited" })).toHaveCount(1, { timeout: 10_000 });
  await shot(page, "02-killed-child-exit.png");

  // F4 by keyboard: focus the control and press Enter.
  await control(page, "F4").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("control-message")).toHaveText("F4: accepted by the API.");
  await expect(page.getByTestId("result-pane")).toContainText(GOLDEN_SHA, { timeout: 60_000 });
  const recoveredMs = Date.now() - killedAt;
  await expect(page.getByTestId("result-pane")).toContainText("Published by generation2");
  await expect(page.getByTestId("order-card")).toContainText("Completed; result published");
  await expect(page.getByTestId("buyer-card")).toContainText("Result available to download");
  const counters = page.getByTestId("evidence-counters");
  for (const text of ["Logical orders1", "Authorizations bound1", "Credited settlements1", "Published results1"])
    await expect(counters).toContainText(text);
  await expect(page.getByLabel("Report preview")).toContainText("{");
  await shot(page, "03-recovered-published-result.png");

  const seqs = await timelineSeqs(page);
  expect(new Set(seqs).size).toBe(seqs.length);
  expect(seqs).toEqual(seqs.map((_, index) => index + 1));

  await page.locator(".timeline li", { hasText: "worker.process_exited" }).getByRole("button").click();
  const inspector = page.locator("#event-inspector");
  await expect(inspector).toContainText("Sourcesupervisor");
  await expect(inspector.getByLabel("Safe payload")).toContainText('"checkpoint": "worker_after_claim"');
  await shot(page, "04-event-inspector.png");

  // A real reconnect: stop the API, see the stream reconnect from its last id, restart it on the same database.
  const lastSeq = seqs.at(-1)!;
  await api.stop("SIGKILL");
  await expect(page.getByTestId("connection")).toHaveText(
    new RegExp(`^Reconnecting from event ${lastSeq} \\(attempt \\d+\\)$`),
    { timeout: 20_000 },
  );
  // Keep the API down through at least one failed snapshot read: the stream must keep its run and cursor.
  await expect(page.getByRole("alert")).toContainText("committed state could not be read", { timeout: 10_000 });
  await expect(page.getByTestId("connection")).toHaveText(new RegExp(`^Reconnecting from event ${lastSeq} `));
  api = startService(API_MAIN, apiEnv);
  await api.waitForEvent("api_ready", 30_000);
  await expect(page.getByTestId("connection")).toHaveText(/^Connected; last event \d+$/, { timeout: 30_000 });
  const afterReconnect = await timelineSeqs(page);
  expect(afterReconnect.slice(0, seqs.length)).toEqual(seqs);
  expect(afterReconnect).toEqual(afterReconnect.map((_, index) => index + 1));
  // Only the very first stream request starts from the beginning; every reconnect resumed from the last applied id.
  expect(streamCursors[0]).toBeNull();
  expect(streamCursors.length).toBeGreaterThan(1);
  expect(streamCursors.slice(1).every((cursor) => cursor === String(lastSeq))).toBe(true);

  const content = await page.content();
  for (const secret of secrets) expect(content.includes(secret), "a secret reached the page").toBe(false);
  for (const body of snapshots) {
    for (const secret of secrets) expect(body.includes(secret), "a secret reached a snapshot").toBe(false);
    expect(body).not.toMatch(/"(signature|authorization|payload|nonce|payer|txHash|idempotencyKey)"/i);
  }
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);
  test.info().attach("run", {
    contentType: "application/json",
    body: JSON.stringify({
      endToEndMs: Date.now() - started,
      killVisibleToPublishedResultVisibleMs: recoveredMs,
      events: afterReconnect.length,
      reconnectedFromSeq: lastSeq,
      streamRequests: streamCursors.length,
      reconnectsWithLastEventId: streamCursors.slice(1).filter((cursor) => cursor === String(lastSeq)).length,
      purchaseThroughPage: true,
      viewport: "1280x800",
      reducedMotion: true,
    }),
  });
});

test("non-operators are refused on every control route, the snapshot and the stream", async () => {
  const session = await fetch(`${origin}/api/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ code: OPERATOR_CODE }),
  });
  expect(session.status).toBe(201);
  const cookie = session.headers.get("set-cookie")!.split(";")[0]!;
  const routes = [
    "commands/purchase",
    "scenarios/drop-response",
    "scenarios/duplicate-purchase",
    "scenarios/crash-worker",
    "scenarios/restart-recover",
  ];
  const matrix: Record<string, Record<string, number>> = {};
  const commandsBefore = (await pool.query("SELECT count(*)::int AS n FROM app.lab_commands")).rows[0].n as number;
  for (const route of routes) {
    const post = (headers: Record<string, string>) =>
      fetch(`${origin}/api/lab/runs/${runId}/${route}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: "{}",
      }).then((r) => r.status);
    matrix[route] = {
      buyerBearer: await post({ Authorization: `Bearer ${BUYER_TOKEN}` }),
      buyerBearerWithOrigin: await post({ Authorization: `Bearer ${BUYER_TOKEN}`, Origin: origin }),
      noCredential: await post({ Origin: origin }),
      operatorForeignOrigin: await post({ Cookie: cookie, Origin: "http://evil.example" }),
      operatorNoOrigin: await post({ Cookie: cookie }),
    };
  }
  const get = (path: string, headers: Record<string, string>) =>
    fetch(`${origin}${path}`, { headers }).then(async (r) => {
      await r.body?.cancel();
      return r.status;
    });
  for (const path of [`/api/runs/${runId}/events`, "/api/dashboard"]) {
    matrix[path.includes("events") ? "stream" : "dashboard"] = {
      buyerBearer: await get(path, { Authorization: `Bearer ${BUYER_TOKEN}` }),
      noCredential: await get(path, {}),
      operatorForeignOrigin: await get(path, { Cookie: cookie, Origin: "http://evil.example" }),
      operator: await get(path, { Cookie: cookie }),
    };
  }
  const instruction = `/api/runs/${runId}/buyer-instruction`;
  matrix["buyerInstruction"] = {
    noCredential: await get(instruction, {}),
    operator: await get(instruction, { Cookie: cookie }),
    buyerBearer: await get(instruction, { Authorization: `Bearer ${BUYER_TOKEN}` }),
  };
  const commandsAfter = (await pool.query("SELECT count(*)::int AS n FROM app.lab_commands")).rows[0].n as number;
  test.info().attach("denied-matrix", {
    contentType: "application/json",
    body: JSON.stringify({ matrix, commandsCreatedByRefusedRequests: commandsAfter - commandsBefore }),
  });
  for (const route of routes)
    expect(matrix[route]).toEqual({
      buyerBearer: 401,
      buyerBearerWithOrigin: 401,
      noCredential: 401,
      operatorForeignOrigin: 403,
      operatorNoOrigin: 403,
    });
  expect(matrix["stream"]).toEqual({ buyerBearer: 401, noCredential: 401, operatorForeignOrigin: 403, operator: 200 });
  expect(matrix["dashboard"]).toEqual({
    buyerBearer: 401,
    noCredential: 401,
    operatorForeignOrigin: 403,
    operator: 200,
  });
  expect(matrix["buyerInstruction"]).toEqual({ noCredential: 401, operator: 401, buyerBearer: 200 });
  expect(commandsAfter).toBe(commandsBefore);
});

test("recorded mode is read only: every control disabled, no API request, narrow layout", async ({ page }) => {
  const recorded: DisplayEvent[] = (await readEvents(pool, runId, 0, 500)).events.map(toDisplayEvent);
  writeFileSync(
    join(scratch, "trace.json"),
    JSON.stringify({ schemaVersion: "fulfill402.trace.v1", events: recorded }),
  );
  const requests: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/") || path.includes("lab-controls")) requests.push(path);
  });
  await page.route("**/trace.json", (route) =>
    route.fulfill({ path: join(scratch, "trace.json"), contentType: "application/json" }),
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${origin}/?mode=recorded`);
  await expect(page.getByTestId("mode-label")).toHaveText("Recorded run — read only");
  await expect(page.getByTestId("connection")).toHaveText(`Recorded run — read only (${recorded.length} events)`);
  for (const id of ["F1", "F2", "F3", "F4"]) {
    await expect(control(page, id)).toBeDisabled();
    await expect(page.getByTestId(`reason-${id}`)).toHaveText(
      "Disabled: Recorded run — read only. Controls cannot affect live infrastructure.",
    );
  }
  await expect(page.locator(".timeline li")).toHaveCount(recorded.length);
  const transition = await control(page, "F1").evaluate((element) => getComputedStyle(element).transitionDuration);
  expect(transition).toBe("0s");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);
  await shot(page, "05-recorded-mode-narrow.png");
  expect(requests).toEqual([]);
  test.info().attach("recorded", {
    contentType: "application/json",
    body: JSON.stringify({ events: recorded.length, apiRequests: requests.length, viewport: "390x844" }),
  });
});
