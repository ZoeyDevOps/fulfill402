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

test.beforeAll(async () => {
  readBuiltReplay();
  server = await startStaticServer({ root: BUILD_DIR });
});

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

test("a scenario view keeps the player and timeline accessible after navigation", async ({ page }) => {
  await page.goto(server.url);
  await page.getByTestId("scenario-F2").click();
  await expect(page.getByTestId("play")).toBeEnabled();
  // Scan the loaded view, not the empty shell: wait until the recorded events are actually on the page.
  const total = await page.getByTestId("event-total").innerText();
  const rows = await page.locator("ol li, ul li").count();
  expect(rows, `event total reads "${total}"`).toBeGreaterThan(0);
  expect(await seriousViolations(page)).toEqual([]);
});

test("the check fails when the page has a serious violation", async ({ page }) => {
  // A control for the check itself: an image with no accessible name is a serious axe finding. Without this,
  // a broken AxeBuilder wiring would look like a clean page.
  await page.goto(server.url);
  await page.evaluate(() => {
    const image = document.createElement("img");
    image.id = "a11y-probe";
    document.body.appendChild(image);
  });
  expect((await seriousViolations(page)).length).toBeGreaterThan(0);
});

test("the player and scrubber are operable from the keyboard", async ({ page }) => {
  // axe does not test keyboard operation, so this covers the part of the checklist it cannot — and it asserts
  // the effect, not just that focus moved: pressing ArrowRight must move the playhead and update its label.
  await page.goto(server.url);
  await page.getByTestId("scenario-F1").click();
  const play = page.getByTestId("play");
  await play.focus();
  await expect(play).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("pause")).toBeEnabled();

  const scrubber = page.getByTestId("scrubber");
  await scrubber.focus();
  await expect(scrubber).toBeFocused();
  const before = Number(await scrubber.inputValue());
  const labelBefore = await scrubber.getAttribute("aria-valuetext");

  await page.keyboard.press("ArrowRight");

  await expect(scrubber).not.toHaveValue(String(before));
  expect(Number(await scrubber.inputValue())).toBeGreaterThan(before);
  expect(await scrubber.getAttribute("aria-valuetext")).not.toBe(labelBefore);
  expect(await page.getByTestId("position").innerText()).not.toBe(labelBefore);
});
