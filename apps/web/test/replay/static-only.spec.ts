import { mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { serializeTrace, TRACE_SCHEMA_VERSION, type TraceFile } from "@fulfill402/contracts";
import { startStaticServer, type StaticServer } from "../../replay/serve.ts";
import { BUILD_DIR, distinctPaths, guardStaticRequests, readBuiltReplay, REPO_ROOT, STATIC_PATH, type BuiltScenario, type RequestGuard } from "./support.ts";

/**
 * M6b item 3: the built replay served alone. Assert on the request set: initial load, playback,
 * scrubbing and scenario navigation request only static assets and trace files; any API, payment, RPC,
 * foreign-origin or mutation request fails the test.
 */

// The page CSP would silently block an attempted live request before it reached the network layer;
// bypassing it here lets the request guard observe and fail on it. The CSP itself is checked in
// test/unit/replay-bundle.test.ts.
test.use({ bypassCSP: true });

let server: StaticServer;
let scenarios: BuiltScenario[];
const evidenceDir = process.env["F402_REPLAY_EVIDENCE_DIR"] ? resolve(REPO_ROOT, process.env["F402_REPLAY_EVIDENCE_DIR"]) : null;

test.beforeAll(async () => {
  scenarios = readBuiltReplay().scenarios;
  server = await startStaticServer({ root: BUILD_DIR });
});

test.afterAll(async () => {
  await server.close();
});

async function screenshot(page: Page, name: string): Promise<void> {
  if (evidenceDir === null) return;
  mkdirSync(evidenceDir, { recursive: true });
  await page.screenshot({ path: join(evidenceDir, name), fullPage: true });
}

const scenario = (id: string) => {
  const found = scenarios.find(item => item.id === id);
  if (!found) throw new Error(`the build has no scenario ${id}`);
  return found;
};

async function attach(guard: RequestGuard, scenariosVisited: string[]): Promise<void> {
  await test.info().attach("static-requests", {
    contentType: "application/json",
    body: JSON.stringify({ distinctPaths: distinctPaths(guard.requests), violations: guard.violations.length, scenariosVisited,
      apiStarted: false, databaseStarted: false, workerStarted: false, rpcConfigured: false }),
  });
}

test("initial load, playback, scrubbing and scenario navigation request only static assets and trace files", async ({ context, page }) => {
  const guard = await guardStaticRequests(context, server.origin);
  const visited: string[] = [];
  const position = page.getByTestId("position");
  const rows = page.locator(".timeline li[data-seq] button");

  await page.goto(server.url);
  await expect(page.getByTestId("mode-label")).toHaveText("Recorded run — read only");
  await expect(page.getByTestId("manifest-state")).toHaveAttribute("data-state", "loaded");
  await expect(page.getByTestId("scenario-F1")).toHaveAttribute("aria-current", "page");
  await expect(page.getByTestId("provenance")).toHaveAttribute("data-provenance", "simulated");
  await expect(page.getByTestId("trace-state")).toHaveAttribute("data-state", "loaded");
  await expect(page.getByTestId("at-start")).toBeVisible();
  visited.push("F1");

  await page.getByTestId("play").click();
  await expect(position).toHaveText("Showing 16 of 16 events", { timeout: 30_000 });
  await expect(rows).toHaveCount(16);
  await expect(page.getByTestId("connection")).toHaveText("Recorded run — read only (16 events)");
  await expect(page.getByTestId("play")).toBeEnabled();
  await screenshot(page, "replay-01-loaded.png");

  // Play from the end restarts; pause mid-way and the position must hold.
  await page.getByTestId("play").click();
  await expect(position).not.toHaveText(/Showing (0|16) of 16 events/);
  await page.getByTestId("pause").click();
  await expect(page.getByTestId("pause")).toBeDisabled();
  const paused = await position.textContent();
  await page.waitForTimeout(1500);
  await expect(position).toHaveText(paused!);

  await page.getByTestId("scrubber").fill("5");
  await expect(position).toHaveText("Showing 5 of 16 events");
  await expect(rows).toHaveCount(5);
  await page.getByTestId("step-forward").click();
  await expect(position).toHaveText("Showing 6 of 16 events");
  await page.getByTestId("step-back").click();
  await expect(position).toHaveText("Showing 5 of 16 events");
  await page.getByTestId("moment-result_published").click();
  await expect(position).toHaveText("Showing 16 of 16 events");
  await rows.nth(7).click();
  await expect(page.locator("#event-inspector")).toContainText("order.admitted");

  for (const item of scenarios) {
    await page.getByTestId(`scenario-${item.id}`).click();
    await expect(page).toHaveURL(`${server.url}#${item.id}`);
    await expect(page.getByTestId(`scenario-${item.id}`)).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId("trace-state")).toHaveAttribute("data-state", "loaded");
    await expect(page.getByTestId("run-id")).toHaveText(item.runId);
    await expect(page.getByTestId("event-total")).toHaveText(String(item.eventCount));
    await expect(page.getByTestId("provenance")).toHaveAttribute("data-provenance", item.provenance);
    // A different scenario starts at 0; re-selecting the current one keeps its position.
    await expect(position).toHaveText(new RegExp(`^Showing \\d+ of ${item.eventCount} events$`));
    visited.push(item.id);
  }

  // A deep link loads the named scenario on a fresh document: hash navigation needs no server rewrite.
  await page.goto("about:blank");
  await page.goto(`${server.url}#F3`);
  await expect(page.getByTestId("scenario-F3")).toHaveAttribute("aria-current", "page");
  await expect(page.getByTestId("run-id")).toHaveText(scenario("F3").runId);
  visited.push("F3");

  await attach(guard, visited);
  expect(guard.violations).toEqual([]);
  expect(guard.requests.length).toBeGreaterThan(0);
  for (const request of guard.requests) {
    expect(request.method).toBe("GET");
    expect(request.url.startsWith(`${server.origin}/`)).toBe(true);
    expect(request.path).toMatch(STATIC_PATH);
    expect(request.path).not.toContain("/api/");
  }
  const paths = new Set(guard.requests.map(request => request.path));
  for (const file of ["traces/index.json", ...scenarios.map(item => item.file)]) expect(paths.has(`/fulfill402/${file}`)).toBe(true);
  expect(server.requests.length).toBeGreaterThan(0);
  for (const served of server.requests) {
    expect(served.method).toBe("GET");
    expect([200, 301]).toContain(served.status);
  }
});

test("failed, invalid and empty runs stay distinct and honest", async ({ browser, context, page }) => {
  const guard = await guardStaticRequests(context, server.origin);
  const visited: string[] = [];
  const traceState = page.getByTestId("trace-state");
  const tampered = JSON.parse(scenario("F3").text) as TraceFile;
  tampered.events[1]!.seq = 3;
  const empty: TraceFile = { schemaVersion: TRACE_SCHEMA_VERSION, runId: scenario("F1").runId, paymentMode: "simulated", simulated: true,
    runState: "ACTIVE", eventCount: 0, lastSeq: 0, events: [] };
  const json = { contentType: "application/json; charset=utf-8" };
  await page.route("**/fulfill402/traces/F2.json", route => route.fulfill({ status: 404, body: "" }));
  await page.route("**/fulfill402/traces/F3.json", route => route.fulfill({ status: 200, ...json, body: serializeTrace(tampered) }));
  await page.route("**/fulfill402/traces/F4-full-restart.json", route => route.fulfill({ status: 200, contentType: "text/html", body: "<html>" }));
  await page.route("**/fulfill402/traces/F4-restart-worker.json", route => route.abort("failed"));
  await page.route("**/fulfill402/traces/F1.json", route => route.fulfill({ status: 200, ...json, body: serializeTrace(empty) }));

  await page.goto(`${server.url}#F2`);
  await expect(traceState).toHaveAttribute("data-state", "unavailable");
  await expect(traceState).toContainText("(HTTP 404)");
  await expect(traceState).toContainText("not an empty replay");
  await expect(page.getByTestId("event-total")).toHaveText("unknown");
  await expect(page.getByTestId("run-id")).toHaveText("unknown");
  await expect(page.getByTestId("play")).toBeDisabled();
  visited.push("F2");

  await page.getByTestId("scenario-F3").click();
  await expect(traceState).toHaveAttribute("data-state", "invalid");
  await expect(traceState).toContainText("is invalid (sequence at events[1].seq)");
  await expect(page.locator(".timeline")).toHaveCount(0);
  await screenshot(page, "replay-02-invalid.png");
  visited.push("F3");

  await page.getByTestId("scenario-F4-full-restart").click();
  await expect(traceState).toHaveAttribute("data-state", "invalid");
  await expect(traceState).toContainText("not_json at file");
  visited.push("F4-full-restart");

  await page.getByTestId("scenario-F4-restart-worker").click();
  await expect(traceState).toHaveAttribute("data-state", "unavailable");
  await expect(traceState).toContainText("(network error)");
  visited.push("F4-restart-worker");

  await page.getByTestId("scenario-F1").click();
  await expect(traceState).toHaveAttribute("data-state", "empty");
  await expect(traceState).toContainText("has no events");
  await expect(page.getByTestId("event-total")).toHaveText("0");
  await expect(page.getByTestId("play")).toBeDisabled();
  visited.push("F1");

  const missing = await context.newPage();
  await missing.route("**/fulfill402/traces/index.json", route => route.fulfill({ status: 503, body: "" }));
  await missing.goto(server.url);
  await expect(missing.getByTestId("manifest-state")).toHaveAttribute("data-state", "unavailable");
  await expect(missing.getByTestId("manifest-state")).toContainText("(HTTP 503)");
  await expect(missing.locator("nav")).toHaveCount(0);
  await expect(missing.getByTestId("mode-label")).toHaveText("Recorded run — read only");
  await missing.close();

  const narrow = await context.newPage();
  await narrow.setViewportSize({ width: 390, height: 844 });
  await narrow.goto(`${server.url}#F4-restart-worker`);
  await expect(narrow.getByTestId("trace-state")).toHaveAttribute("data-state", "loaded");
  await narrow.getByTestId("moment-result_published").click();
  await expect(narrow.locator(".timeline li[data-seq]")).toHaveCount(scenario("F4-restart-worker").eventCount);
  const overflow = await narrow.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  expect(overflow.scroll).toBeLessThanOrEqual(overflow.client);
  await screenshot(narrow, "replay-03-narrow.png");
  await narrow.close();

  // The guard is not vacuous: live-looking requests made from the page are recorded and aborted.
  const probeContext = await browser.newContext({ bypassCSP: true });
  const probeGuard = await guardStaticRequests(probeContext, server.origin);
  const probe = await probeContext.newPage();
  await probe.goto(server.url);
  await expect(probe.getByTestId("manifest-state")).toHaveAttribute("data-state", "loaded");
  const outcomes = await probe.evaluate(async () => Promise.all([
    fetch("/fulfill402/api/runs"), fetch("traces/index.json?fresh=1"), fetch("http://example.invalid/rpc"), fetch("traces/index.json", { method: "POST" }),
  ].map(attempt => attempt.then(() => "reached", () => "blocked"))));
  expect(outcomes).toEqual(["blocked", "blocked", "blocked", "blocked"]);
  expect(probeGuard.violations.map(violation => violation.reason).sort()).toEqual(["api_path", "foreign_origin", "non_get", "query"]);
  await probeContext.close();

  await attach(guard, visited);
  expect(guard.violations).toEqual([]);
  for (const request of guard.requests) expect(request.path).toMatch(STATIC_PATH);
});

test("a WebSocket attempt from the already-open page fixture is blocked and fails the proof", async ({ context, page }) => {
  // Same lifecycle as the proofs above: the page fixture exists before the guard is installed.
  let upgrades = 0;
  const rpc = createServer();
  rpc.on("upgrade", (_request, socket) => { upgrades += 1; socket.destroy(); });
  await new Promise<void>(done => rpc.listen(0, "127.0.0.1", done));
  try {
    const guard = await guardStaticRequests(context, server.origin);
    await page.goto(server.url);
    await expect(page.getByTestId("manifest-state")).toHaveAttribute("data-state", "loaded");
    const rpcUrl = `ws://127.0.0.1:${(rpc.address() as { port: number }).port}/rpc`;
    await page.evaluate(url => new Promise<void>(done => {
      const socket = new WebSocket(url);
      socket.onopen = () => { socket.close(); done(); };
      socket.onerror = () => done();
      socket.onclose = () => done();
    }), rpcUrl);
    await expect.poll(() => guard.violations.filter(violation => violation.reason === "websocket").length).toBeGreaterThan(0);
    expect(upgrades).toBe(0);
  } finally {
    rpc.closeAllConnections();
    await new Promise<void>(done => rpc.close(() => done()));
  }
});
