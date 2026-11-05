import { spawnSync } from "node:child_process";

/**
 * Headless M4 scenario runner (no browser): F1-F4 against real API, worker supervisor and buyer
 * processes on the disposable PostgreSQL named by F402_TEST_ADMIN_URL. Each scenario writes its
 * allowlisted assertion summary to docs/evidence (or F402_SCENARIO_EVIDENCE_DIR, relative to the
 * repository root). Exits with the suite's status.
 */
if (!process.env["F402_TEST_ADMIN_URL"]) {
  process.stderr.write("lab:scenarios needs F402_TEST_ADMIN_URL (a disposable PostgreSQL 17 admin connection)\n");
  process.exit(2);
}
const result = spawnSync("pnpm", ["--filter", "@fulfill402/api", "exec", "vitest", "run", "test/integration/scenarios.test.ts"], {
  stdio: "inherit",
  shell: process.platform === "win32",
  env: { ...process.env, F402_SCENARIO_EVIDENCE_DIR: process.env["F402_SCENARIO_EVIDENCE_DIR"] ?? "docs/evidence" },
});
process.exit(result.status ?? 1);
