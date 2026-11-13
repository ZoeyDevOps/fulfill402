import { defineConfig, devices, type ReporterDescription } from "@playwright/test";

/**
 * M6b static-only proof and walkthrough recorder. No API, database, worker or RPC is started: the built
 * replay is served by replay/serve.ts under /fulfill402/. Separate from the live test:e2e config.
 */
const evidenceDir = process.env["F402_REPLAY_EVIDENCE_DIR"];
const reporter: ReporterDescription[] = evidenceDir
  ? [["list"], ["../e2e/summary-reporter.ts", { outDir: evidenceDir, fileName: "replay-playwright-summary.json" }]]
  : [["list"]];

export default defineConfig({
  testDir: ".",
  timeout: 240_000,
  workers: 1,
  fullyParallel: false,
  retries: 0,
  reporter,
  // A blocked action (an overlay, a disabled control) fails within seconds instead of hanging to the test timeout.
  use: { trace: "off", screenshot: "off", video: "off", actionTimeout: 15_000 },
  projects: [
    {
      name: "static-only",
      testMatch: "static-only.spec.ts",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } },
    },
    {
      name: "accessibility",
      testMatch: "accessibility.spec.ts",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } },
    },
    {
      name: "walkthrough",
      testMatch: ["walkthrough.spec.ts", "walkthrough-duration.spec.ts"],
      use: { ...devices["Desktop Chrome"] },
    },
  ],
});
