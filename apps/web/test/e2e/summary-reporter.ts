import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { FullResult, Reporter, TestCase, TestResult } from "@playwright/test/reporter";

/** The installed runner, so the summary names the Playwright that actually ran, not a remembered pin. */
const PLAYWRIGHT_VERSION = (
  JSON.parse(readFileSync(new URL("../../node_modules/@playwright/test/package.json", import.meta.url), "utf8")) as {
    version: string;
  }
).version;

/**
 * Writes a Playwright summary (default docs/evidence/m5/playwright-summary.json): titles, outcomes and
 * durations only — no paths, no output. A relative outDir resolves against the repository root.
 */
const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));

export default class SummaryReporter implements Reporter {
  #outDir: string;
  #fileName: string;
  #tests: { title: string; status: string; durationMs: number; attachments: Record<string, unknown> }[] = [];
  #started = Date.now();

  constructor(options: { outDir?: string; fileName?: string } = {}) {
    this.#outDir = resolve(REPO_ROOT, options.outDir ?? "docs/evidence/m5");
    this.#fileName = options.fileName ?? "playwright-summary.json";
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    const attachments: Record<string, unknown> = {};
    for (const item of result.attachments) {
      if (item.contentType === "application/json" && item.body)
        attachments[item.name] = JSON.parse(item.body.toString("utf8"));
    }
    this.#tests.push({
      title: test.titlePath().slice(-2).join(" › "),
      status: result.status,
      durationMs: result.duration,
      attachments,
    });
  }

  onEnd(result: FullResult): void {
    mkdirSync(this.#outDir, { recursive: true });
    const summary = {
      schema: "fulfill402.e2e-summary.v1",
      generatedAt: new Date().toISOString(),
      runner: {
        playwright: PLAYWRIGHT_VERSION,
        browser: "chromium",
        node: process.version,
        platform: process.platform,
      },
      status: result.status,
      durationMs: Date.now() - this.#started,
      totals: {
        passed: this.#tests.filter((t) => t.status === "passed").length,
        failed: this.#tests.filter(
          (t) => t.status === "failed" || t.status === "timedOut" || t.status === "interrupted",
        ).length,
        skipped: this.#tests.filter((t) => t.status === "skipped").length,
      },
      tests: this.#tests,
    };
    writeFileSync(join(this.#outDir, this.#fileName), `${JSON.stringify(summary, null, 2)}\n`);
  }
}
