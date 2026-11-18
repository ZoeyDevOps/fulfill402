import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { startStaticServer, type StaticServer } from "../../replay/serve.ts";
import { BUILD_DIR, readBuiltReplay } from "./support.ts";

/**
 * M7: accessibility of the published artifact. The replay is what a visitor sees first and the only surface
 * that ships as a static bundle, so it is checked here with axe against WCAG 2.1 A and AA. Serious and
 * critical violations fail the run; moderate and minor ones are attached so they are visible rather than
 * silently tolerated.
 */

let server: StaticServer;
let scenarios: ReturnType<typeof readBuiltReplay>["scenarios"];

test.beforeAll(async () => {
  ({ scenarios } = readBuiltReplay());
  server = await startStaticServer({ root: BUILD_DIR });
});

function runIdOf(scenarioId: string): string {
  const scenario = scenarios.find((candidate) => candidate.id === scenarioId);
  if (!scenario) throw new Error(`scenario ${scenarioId} is not in the replay manifest`);
  return scenario.runId;
}

test.afterAll(async () => {
  await server.close();
});

async function seriousViolations(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  await test.info().attach("axe-violations", {
    contentType: "application/json",
    body: JSON.stringify(results.violations, null, 2),
  });
  return results.violations
    .filter((violation) => violation.impact === "serious" || violation.impact === "critical")
    .map((violation) => `${violation.id} (${violation.impact}): ${violation.nodes.length} node(s) — ${violation.help}`);
}

test("the loaded replay has no serious or critical accessibility violation", async ({ page }) => {
  await page.goto(server.url);
  await expect(page.getByTestId("mode-label")).toHaveText("Recorded run — read only");
  expect(await seriousViolations(page)).toEqual([]);
});

// The trace loads asynchronously; scanning before it arrives checks an empty shell. Waiting for a number is
// not enough: just after a scenario click the counter can still show the previous scenario's total, which is
// how a CI run read the word "unknown" and failed. The run id is the identity of the loaded trace, so wait
// for that first and only then read the count.
async function waitForLoadedScenario(page: Page, scenarioId: string) {
  await expect(page.getByTestId("run-id")).toHaveText(runIdOf(scenarioId));
  const counter = page.getByTestId("event-total");
  await expect(counter).not.toHaveText("unknown");
  const total = Number((await counter.innerText()).trim());
  expect(total, `event total read as "${await counter.innerText()}"`).toBeGreaterThan(0);
  return total;
}

test("a populated scenario with the timeline and inspector open has no serious violation", async ({ page }) => {
  await page.goto(server.url);
  await page.getByTestId("scenario-F2").click();
  await waitForLoadedScenario(page, "F2");

  // At the start the timeline is deliberately empty and says so; the rows appear once the playhead moves.
  await expect(page.getByTestId("at-start")).toBeVisible();
  await page.getByTestId("step-forward").click();
  const rows = page.locator("ol.timeline li[data-seq]");
  await expect(rows.first()).toBeVisible();
  expect(await rows.count()).toBeGreaterThan(0);

  await page.locator("button.event-row").first().click();
  await expect(page.locator("#event-inspector")).toBeVisible();

  expect(await seriousViolations(page)).toEqual([]);
});

test("the accessibility check reports an injected violation, so a clean page means something", async ({ page }) => {
  // The two scans above prove nothing on their own: a mis-wired AxeBuilder, an empty rule set or a page that
  // never loaded would also report zero violations. Inject the shape axe must catch and require the same
  // helper to report it — the checklist's claim that the gate includes a control rests on this test.
  await page.goto(server.url);
  await expect(page.getByTestId("mode-label")).toHaveText("Recorded run — read only");
  await page.evaluate(() => {
    const image = document.createElement("img");
    image.id = "injected-without-alt";
    image.src = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
    document.body.append(image);
  });

  const violations = await seriousViolations(page);
  expect(
    violations.some((violation) => violation.startsWith("image-alt")),
    `expected an image-alt violation among ${JSON.stringify(violations)}`,
  ).toBe(true);

  await page.evaluate(() => document.querySelector("#injected-without-alt")?.remove());
});

test("the player, scrubber and timeline are operable from the keyboard", async ({ page }) => {
  // axe does not test keyboard operation, so this covers the part of the checklist it cannot — and every
  // assertion is an effect, not a focus change. Playback is paused before the scrubber step so the only thing
  // that can move the playhead is the key press.
  await page.goto(server.url);
  await page.getByTestId("scenario-F1").click();
  await waitForLoadedScenario(page, "F1");

  const play = page.getByTestId("play");
  await play.focus();
  await expect(play).toBeFocused();
  await page.keyboard.press("Enter");
  const pause = page.getByTestId("pause");
  await expect(pause).toBeEnabled();
  await pause.focus();
  await page.keyboard.press("Enter");
  await expect(pause).toBeDisabled();

  const scrubber = page.getByTestId("scrubber");
  await scrubber.focus();
  await expect(scrubber).toBeFocused();
  const before = Number(await scrubber.inputValue());
  const labelBefore = await scrubber.getAttribute("aria-valuetext");
  await page.keyboard.press("ArrowRight");

  // Exactly one step: any advance by autoplay would break the equality, since playback is paused above.
  await expect.poll(async () => Number(await scrubber.inputValue())).toBe(before + 1);
  expect(await scrubber.getAttribute("aria-valuetext")).not.toBe(labelBefore);
  await expect(page.getByTestId("position")).not.toHaveText(labelBefore ?? "");

  // A timeline row reached by keyboard opens the inspector.
  const firstRow = page.locator("button.event-row").first();
  await firstRow.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#event-inspector")).toBeVisible();
});
