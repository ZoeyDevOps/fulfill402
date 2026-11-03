import { parseArgs } from "node:util";
import { formatChecks, portFreeOnLoopback, runDoctor } from "./lib/doctor.ts";
import { labPaths } from "./lib/paths.ts";
import { runFixed } from "./lib/run.ts";

/** pnpm lab:doctor — checks prerequisites and reports each problem with a fixed, safe message. */
const USAGE = "Usage: pnpm lab:doctor\n\nChecks Node.js, pnpm, Docker, Compose, the loopback port, volumes and the payment profile.\n";

async function main(): Promise<number> {
  try {
    const { values } = parseArgs({ args: process.argv.slice(2), options: { help: { type: "boolean", short: "h" } }, strict: true, allowPositionals: false });
    if (values.help) {
      process.stdout.write(USAGE);
      return 0;
    }
  } catch {
    process.stderr.write(`lab:doctor: unexpected argument\n\n${USAGE}`);
    return 2;
  }
  const checks = await runDoctor({
    paths: labPaths(),
    run: runFixed,
    nodeVersion: process.version,
    userAgent: process.env["npm_config_user_agent"],
    portFree: portFreeOnLoopback,
    env: process.env,
  });
  process.stdout.write(formatChecks(checks));
  return checks.some(check => check.status === "fail") ? 1 : 0;
}

process.exitCode = await main();
