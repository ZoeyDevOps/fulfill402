import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { parseComposeEnv, SECRET_SPECS } from "./lib/files.ts";
import { createSimulatedRun, fixtureHash } from "./lib/operator.ts";
import { labPaths } from "./lib/paths.ts";

/**
 * pnpm lab:run — creates the lab's one active simulated run through the running API (pnpm lab:up),
 * as the local operator, and prints its id for `pnpm lab:buyer purchase --run <id>`. If a run is
 * already active it prints that run's id instead. No credential is printed.
 */
const USAGE = "Usage: pnpm lab:run\n\nCreates (or reports) the active simulated run in the running lab.\n";

const REASONS = {
  unreachable: "the API is not reachable; start the lab with pnpm lab:up",
  login_refused: "the API refused the operator bootstrap code; rerun pnpm lab:init and restart the lab",
  rejected: "the API refused the run request",
  unexpected_response: "the API answered unexpectedly",
} as const;

async function main(): Promise<number> {
  try {
    const { values } = parseArgs({ args: process.argv.slice(2), options: { help: { type: "boolean", short: "h" } }, strict: true, allowPositionals: false });
    if (values.help) {
      process.stdout.write(USAGE);
      return 0;
    }
  } catch {
    process.stderr.write(`lab:run: unexpected argument\n\n${USAGE}`);
    return 2;
  }
  const paths = labPaths();
  let settings: ReturnType<typeof parseComposeEnv>;
  let code: string;
  try {
    settings = parseComposeEnv(readFileSync(paths.composeEnv, "utf8"));
    code = readFileSync(join(paths.secrets, "operator_bootstrap_code"), "utf8").replace(/\r?\n$/, "");
  } catch {
    process.stderr.write("lab:run: local settings are missing; run pnpm lab:init first\n");
    return 1;
  }
  const spec = SECRET_SPECS.find(candidate => candidate.name === "operator_bootstrap_code")!;
  if ("error" in settings || !spec.pattern.test(code)) {
    process.stderr.write("lab:run: local settings are malformed; run pnpm lab:doctor\n");
    return 1;
  }
  const outcome = await createSimulatedRun({ origin: `http://127.0.0.1:${settings.port}`, code, fixtureHash: fixtureHash() });
  if (outcome.kind === "failed") {
    process.stderr.write(`lab:run: ${REASONS[outcome.reason]}\n`);
    return 1;
  }
  process.stdout.write(
    [
      outcome.kind === "created" ? `Created simulated run ${outcome.runId}` : `A simulated run is already active: ${outcome.runId}`,
      `Purchase with: pnpm lab:up --headless && pnpm lab:buyer purchase --run ${outcome.runId}`,
      "",
    ].join("\n"),
  );
  return 0;
}

process.exitCode = await main();
