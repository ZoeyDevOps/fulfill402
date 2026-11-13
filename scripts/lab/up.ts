import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { composeEnv, stopBuyerDaemonArgs, upArgs } from "./lib/compose.ts";
import { formatChecks, portFreeOnLoopback, runDoctor } from "./lib/doctor.ts";
import { parseComposeEnv } from "./lib/files.ts";
import { labPaths } from "./lib/paths.ts";
import { runFixed } from "./lib/run.ts";

/**
 * pnpm lab:up [--headless] — builds and starts the lab, then waits for real readiness: Compose
 * health checks, followed by the API's own health probe from the host. --headless leaves the buyer
 * daemon stopped so the buyer can run as a CLI. Volumes and buyer state are reused as they are.
 */
const USAGE = `Usage: pnpm lab:up [--headless]

  --headless   Start without the buyer daemon (for running the buyer CLI)
`;
const READY_TIMEOUT_MS = 120_000;

async function waitForHealth(port: number): Promise<boolean> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(3000) });
      const body = (await response.json()) as { status?: string; schema?: { compatible?: boolean } };
      if (response.status === 200 && body.status === "ready" && body.schema?.compatible === true) return true;
    } catch {
      // Not ready yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return false;
}

async function main(): Promise<number> {
  let headless = false;
  try {
    const { values } = parseArgs({
      args: process.argv.slice(2),
      options: { headless: { type: "boolean" }, help: { type: "boolean", short: "h" } },
      strict: true,
      allowPositionals: false,
    });
    if (values.help) {
      process.stdout.write(USAGE);
      return 0;
    }
    headless = values.headless === true;
  } catch {
    process.stderr.write(`lab:up: unexpected argument\n\n${USAGE}`);
    return 2;
  }

  const paths = labPaths();
  const checks = await runDoctor({
    paths,
    run: runFixed,
    nodeVersion: process.version,
    userAgent: process.env["npm_config_user_agent"],
    portFree: portFreeOnLoopback,
    env: process.env,
  });
  if (checks.some((check) => check.status === "fail")) {
    process.stdout.write(formatChecks(checks));
    process.stdout.write("lab:up stopped before starting anything.\n");
    return 1;
  }
  const settings = parseComposeEnv(readFileSync(paths.composeEnv, "utf8"));
  if ("error" in settings) return 1;
  const env = composeEnv(paths);

  if (headless) {
    const stopped = await runFixed("docker", stopBuyerDaemonArgs(paths), { env, inherit: true });
    if (stopped.code !== 0) {
      process.stderr.write("lab:up: could not stop the buyer daemon; refusing to start a headless lab beside it\n");
      return 1;
    }
  }
  const up = await runFixed("docker", upArgs(paths, { headless, waitTimeoutSeconds: 300 }), { env, inherit: true });
  if (up.code !== 0) {
    process.stderr.write(
      "lab:up: Compose did not bring every service to a healthy state; see the output above (pnpm lab:down keeps all data)\n",
    );
    return 1;
  }
  if (!(await waitForHealth(settings.port))) {
    process.stderr.write("lab:up: services started, but the API health probe did not report ready\n");
    return 1;
  }
  process.stdout.write(
    [
      `Fulfill402 lab is ready at http://127.0.0.1:${settings.port}`,
      "Payments: SIMULATED PAYMENTS. The lab runs a purchase through durable execution to a published report; funded testnet settlement remains unavailable.",
      `Buyer daemon: ${headless ? "not running (headless)" : "running"}`,
      "Stop with pnpm lab:down; databases and buyer state are kept.",
      "",
    ].join("\n"),
  );
  return 0;
}

process.exitCode = await main();
