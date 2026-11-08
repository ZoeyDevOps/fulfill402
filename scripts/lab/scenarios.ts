import { spawnSync } from "node:child_process";

/**
 * Headless scenario runner (no browser): F1-F4 against real API, worker supervisor and buyer
 * processes on the disposable PostgreSQL named by F402_TEST_ADMIN_URL. Each scenario writes its
 * allowlisted assertion summary (scenario-*.json) and its sanitized fulfill402.trace.v1 export
 * (trace-*.json) to docs/evidence (or F402_SCENARIO_EVIDENCE_DIR, relative to the repository root).
 * The summaries record the tested commit and whether the working tree matched it. Exits with the
 * suite's status.
 */
if (!process.env["F402_TEST_ADMIN_URL"]) {
  process.stderr.write("lab:scenarios needs F402_TEST_ADMIN_URL (a disposable PostgreSQL 17 admin connection)\n");
  process.exit(2);
}
const git = (args: string[]) => spawnSync("git", args, { encoding: "utf8" });
const head = git(["rev-parse", "HEAD"]);
const status = git(["status", "--porcelain", "--untracked-files=no"]);
const revision = head.status === 0 ? head.stdout.trim() : "";
const result = spawnSync("pnpm", ["--filter", "@fulfill402/api", "exec", "vitest", "run", "test/integration/scenarios.test.ts"], {
  stdio: "inherit",
  shell: process.platform === "win32",
  env: { ...process.env, F402_SCENARIO_EVIDENCE_DIR: process.env["F402_SCENARIO_EVIDENCE_DIR"] ?? "docs/evidence",
    F402_EVIDENCE_REVISION: revision, F402_EVIDENCE_TREE_CLEAN: status.status === 0 && status.stdout.trim() === "" ? "1" : "0" },
});
process.exit(result.status ?? 1);
