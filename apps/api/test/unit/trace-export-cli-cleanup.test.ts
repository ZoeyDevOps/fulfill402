import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

it("trace:export setup failure reports its original error without a teardown error", () => {
  const directory = mkdtempSync(join(tmpdir(), "f402-cli-setup-failure-"));
  try {
    const report = join(directory, "result.json");
    const env = { ...process.env };
    delete env["F402_TEST_ADMIN_URL"];
    const require = createRequire(import.meta.url);
    const vitest = join(dirname(require.resolve("vitest/package.json")), "vitest.mjs");
    const child = spawnSync(process.execPath, [vitest, "run", "test/integration/trace-export-cli.test.ts",
      "--reporter=json", `--outputFile=${report}`], {
      cwd: fileURLToPath(new URL("../../", import.meta.url)), env, encoding: "utf8", timeout: 30_000,
    });
    expect(child.error).toBeUndefined();
    expect(child.status).toBe(1);
    const result = JSON.parse(readFileSync(report, "utf8")) as {
      numFailedTests: number;
      testResults: { assertionResults: { failureMessages: string[] }[] }[];
    };
    expect(result.numFailedTests).toBe(4);
    const failures = result.testResults.flatMap(test => test.assertionResults);
    expect(failures).toHaveLength(4);
    for (const failure of failures) {
      expect(failure.failureMessages.join("\n")).toContain("F402_TEST_ADMIN_URL is required for integration tests");
      expect(failure.failureMessages.join("\n")).not.toContain("closeAllConnections");
      expect(failure.failureMessages).toHaveLength(1);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 40_000);
