import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { measureWalkthrough } from "./walkthrough-duration.ts";
import { startStaticServer } from "../../replay/serve.ts";
import {
  BASE_PATH,
  BUILD_DIR,
  distinctPaths,
  guardStaticRequests,
  readBuiltReplay,
  REPO_ROOT,
  type BuiltScenario,
} from "./support.ts";

/**
 * M6b item 4: records the 90-120 second walkthrough by driving the built static replay through the
 * observed F1-F4 simulated traces recorded at 8e2c65f. Every segment is labelled with its scenario and
 * run; all are simulated and none is chain evidence. Writes walkthrough.webm and walkthrough.json with
 * the measured duration.
 */
const OUT_DIR = resolve(REPO_ROOT, process.env["F402_WALKTHROUGH_DIR"] ?? "docs/evidence/m6/walkthrough");
const WIDTH = 1280;
const HEIGHT = 720;
/** The installed runner, so the record names the Playwright that actually ran, not a remembered pin. */
const PLAYWRIGHT_VERSION = (
  JSON.parse(readFileSync(new URL("../../node_modules/@playwright/test/package.json", import.meta.url), "utf8")) as {
    version: string;
  }
).version;

interface Segment {
  title: string;
  scenario: string | null;
  caption: string;
  /** Drives the page; `hold` pauses for the given milliseconds so the viewer can read the state. Tune pacing here. */
  run(page: Page, hold: (ms: number) => Promise<void>, find: Finder): Promise<void>;
}

type Finder = (scenario: string, eventType: string, control?: string) => number;

const position = (page: Page) => page.getByTestId("position");
const select = (page: Page, seq: number) => page.locator(`.timeline li[data-seq="${seq}"] button`).click();
async function open(page: Page, id: string): Promise<void> {
  await page.getByTestId(`scenario-${id}`).click();
  await expect(page.getByTestId("trace-state")).toHaveAttribute("data-state", "loaded");
}

const SEGMENTS: readonly Segment[] = [
  {
    title: "introduction",
    scenario: null,
    caption:
      "This agent buys one report over x402. Fulfill402 keeps the purchase recoverable when processes fail. Every segment replays events observed in simulated lab runs recorded at 8e2c65f: no real money, not chain evidence.",
    run: async (_page, hold) => {
      await hold(14_000);
    },
  },
  {
    title: "F1 purchase",
    scenario: "F1",
    caption: "Purchase: intent, 402 challenge, authorization, simulated settlement, then paid admission — one order.",
    run: async (page, hold, find) => {
      await page.getByTestId("play").click();
      await expect(position(page)).toHaveText("Showing 8 of 16 events", { timeout: 20_000 });
      await page.getByTestId("pause").click();
      // The moment pins the position exactly at the admission even if one more tick landed before the pause.
      await page.getByTestId("moment-paid_admission").click();
      await select(page, find("F1", "order.admitted"));
      await hold(8_000);
    },
  },
  {
    title: "F1 response loss",
    scenario: "F1",
    caption:
      "F1: the API drops the response after admission committed. The buyer recovers the same order; one result is published.",
    run: async (page, hold, find) => {
      await page.getByTestId("moment-drop_response").click();
      await select(page, find("F1", "scenario.applied", "drop_response"));
      await hold(8_000);
      await page.getByTestId("moment-result_published").click();
      await select(page, find("F1", "result.published"));
      await hold(8_000);
    },
  },
  {
    title: "F2 deduplication",
    scenario: "F2",
    caption: "F2: two concurrent copies of one authorization. One order, one credited settlement, one result.",
    run: async (page, hold, find) => {
      await open(page, "F2");
      await page.getByTestId("moment-duplicate_purchase").click();
      await select(page, find("F2", "scenario.applied", "duplicate_purchase"));
      await hold(7_000);
      await page.getByTestId("moment-result_published").click();
      await select(page, find("F2", "payment.simulated_settlement"));
      await hold(8_000);
    },
  },
  {
    title: "F3 worker exit",
    scenario: "F3",
    caption: "F3: the worker child is killed after claiming the job. Its actual exit is recorded; no result yet.",
    run: async (page, hold, find) => {
      await open(page, "F3");
      await page.getByTestId("moment-crash_worker").click();
      await hold(6_000);
      await page.getByTestId("moment-worker_exit").click();
      await select(page, find("F3", "worker.process_exited"));
      await hold(8_000);
    },
  },
  {
    title: "F4 restart and recovery",
    scenario: "F4-restart-worker",
    caption:
      "F4: restart and recover. Generation 1 is abandoned, a retry claims the job and the expected result is published from generation 2. Execution may retry; one result is published.",
    run: async (page, hold, find) => {
      await open(page, "F4-restart-worker");
      await page.getByTestId("moment-worker_exit").click();
      await hold(4_000);
      await page.getByTestId("play").click();
      await expect(position(page)).toHaveText("Showing 21 of 21 events", { timeout: 20_000 });
      await select(page, find("F4-restart-worker", "result.published"));
      await hold(10_000);
    },
  },
  {
    title: "close",
    scenario: null,
    caption:
      "Not shown: a funded Base Sepolia run. That item is blocked on owner authorization; nothing in this recording is chain evidence.",
    run: async (_page, hold) => {
      await hold(10_000);
    },
  },
];

/** Creates or updates the fixed caption overlay: a label line and a text line. It is recorded, not part of the replay. */
async function caption(page: Page, label: string, text: string): Promise<void> {
  await page.evaluate(
    ([labelLine, textLine]) => {
      let box = document.getElementById("walkthrough-caption");
      if (!box) {
        box = document.createElement("div");
        box.id = "walkthrough-caption";
        box.setAttribute("aria-hidden", "true");
        box.style.cssText =
          "position:fixed;left:50%;bottom:1rem;transform:translateX(-50%);max-width:90%;z-index:10;pointer-events:none;" +
          "background:rgba(17,17,17,0.92);color:#fff;font:20px/1.4 system-ui,sans-serif;padding:0.75rem 1rem;border-radius:0.375rem;";
        document.body.append(box);
      }
      const head = document.createElement("div");
      head.style.cssText = "font-weight:700;font-size:16px;letter-spacing:0.03em;";
      head.textContent = labelLine;
      const body = document.createElement("div");
      body.textContent = textLine;
      box.replaceChildren(head, body);
    },
    [label, text] as const,
  );
}

test("records the 90-120 second walkthrough of the static replay from observed simulated runs", async ({ browser }) => {
  test.setTimeout(240_000);
  const { scenarios } = readBuiltReplay();
  const byId = (id: string): BuiltScenario => {
    const found = scenarios.find((item) => item.id === id);
    if (!found) throw new Error(`the build has no scenario ${id}`);
    return found;
  };
  // Seqs come from the built trace bytes the page itself loads; none is hard-coded.
  const find: Finder = (id, eventType, control) => {
    const trace = JSON.parse(byId(id).text) as {
      events: { seq: number; eventType: string; data: Record<string, unknown> }[];
    };
    const event = trace.events.find(
      (item) => item.eventType === eventType && (control === undefined || item.data["control"] === control),
    );
    if (!event) throw new Error(`${id} has no ${eventType}${control ? ` ${control}` : ""}`);
    return event.seq;
  };
  mkdirSync(OUT_DIR, { recursive: true });
  const videoDir = mkdtempSync(join(tmpdir(), "f402-walkthrough-"));
  const server = await startStaticServer({ root: BUILD_DIR, basePath: BASE_PATH });
  try {
    // bypassCSP only so the caption overlay's inline styles apply; the request guard still fails any non-static request.
    const context = await browser.newContext({
      viewport: { width: WIDTH, height: HEIGHT },
      recordVideo: { dir: videoDir, size: { width: WIDTH, height: HEIGHT } },
      bypassCSP: true,
    });
    const guard = await guardStaticRequests(context, server.origin);
    const page = await context.newPage();
    const t0 = Date.now();
    await page.goto(`${server.url}#F1`);
    await expect(page.getByTestId("trace-state")).toHaveAttribute("data-state", "loaded");

    const segments: {
      index: number;
      title: string;
      scenario: string | null;
      runId: string | null;
      sameRunAs: number | null;
      provenance: string | null;
      revision: string | null;
      startMs: number;
      endMs: number;
    }[] = [];
    for (const [offset, segment] of SEGMENTS.entries()) {
      const index = offset + 1;
      const startMs = Date.now() - t0;
      const source = segment.scenario === null ? null : byId(segment.scenario);
      const runId = source?.runId ?? null;
      const sameRunAs = runId === null ? null : (segments.find((earlier) => earlier.runId === runId)?.index ?? null);
      const label = [
        `Segment ${index}/${SEGMENTS.length}`,
        segment.scenario ?? segment.title,
        "SIMULATED",
        ...(runId === null ? [] : [`run ${runId.slice(0, 8)}`]),
        ...(sameRunAs === null ? [] : [`same run as segment ${sameRunAs}`]),
      ].join(" · ");
      await caption(page, label, segment.caption);
      await segment.run(page, (ms) => page.waitForTimeout(ms), find);
      segments.push({
        index,
        title: segment.title,
        scenario: segment.scenario,
        runId,
        sameRunAs,
        provenance: source?.provenance ?? null,
        revision: source?.revision ?? null,
        startMs,
        endMs: Date.now() - t0,
      });
    }

    const video = page.video();
    if (!video) throw new Error("the context recorded no video");
    await context.close();
    const wallClockDurationMs = Date.now() - t0;
    const videoPath = join(OUT_DIR, "walkthrough.webm");
    await video.saveAs(videoPath);
    const measurement = measureWalkthrough(videoPath, wallClockDurationMs);
    const { durationMs } = measurement;
    const bytes = readFileSync(videoPath);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const record = {
      schema: "fulfill402.walkthrough.v2",
      recordedAt: new Date().toISOString(),
      ...measurement,
      video: { file: "walkthrough.webm", bytes: bytes.length, sha256, width: WIDTH, height: HEIGHT },
      source: "static replay build served on 127.0.0.1 under /fulfill402/; no API, database, worker or RPC running",
      paymentModes: ["simulated"],
      chainEvidence: false,
      segments,
      requests: { violations: guard.violations.length, distinctPaths: distinctPaths(guard.requests) },
      runner: {
        node: process.version,
        playwright: PLAYWRIGHT_VERSION,
        browser: "chromium",
        platform: process.platform,
      },
    };
    writeFileSync(join(OUT_DIR, "walkthrough.json"), `${JSON.stringify(record, null, 2)}\n`);

    expect(durationMs).toBeGreaterThanOrEqual(90_000);
    expect(durationMs).toBeLessThanOrEqual(120_000);
    expect(bytes.length).toBeGreaterThan(0);
    const written = JSON.parse(readFileSync(join(OUT_DIR, "walkthrough.json"), "utf8")) as typeof record;
    expect(written.video.sha256).toBe(sha256);
    expect(segments).toHaveLength(7);
    segments.forEach((segment, at) => {
      expect(segment.startMs).toBeLessThan(segment.endMs);
      if (at > 0) expect(segment.startMs).toBeGreaterThanOrEqual(segments[at - 1]!.endMs);
    });
    expect(segments.slice(1, 6).map((segment) => segment.scenario)).toEqual([
      "F1",
      "F1",
      "F2",
      "F3",
      "F4-restart-worker",
    ]);
    for (const segment of segments.slice(1, 6)) {
      expect(segment.runId).toBe(byId(segment.scenario!).runId);
      expect(segment.provenance).toBe("simulated");
      expect(segment.revision).toBe("8e2c65f");
    }
    expect(segments[5]!.sameRunAs).toBe(5);
    expect(written.paymentModes).toEqual(["simulated"]);
    expect(written.chainEvidence).toBe(false);
    expect(guard.violations).toEqual([]);
  } finally {
    await server.close();
    rmSync(videoDir, { recursive: true, force: true });
  }
});
