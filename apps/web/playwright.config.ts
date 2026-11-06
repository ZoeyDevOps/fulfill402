import { defineConfig, devices } from "@playwright/test";

/**
 * M5 end-to-end: Chromium only, one worker, against real API and worker processes on the disposable
 * PostgreSQL named by F402_TEST_ADMIN_URL. The summary reporter writes the machine-readable result to
 * docs/evidence/m5; screenshots go to the same directory.
 */
export default defineConfig({
  testDir: "test/e2e",
  testMatch: "*.spec.ts",
  timeout: 240_000,
  workers: 1,
  fullyParallel: false,
  retries: 0,
  reporter: [["list"], ["./test/e2e/summary-reporter.ts"]],
  use: { trace: "off", screenshot: "off", video: "off" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } } }],
});
