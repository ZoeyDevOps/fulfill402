import { parseArgs } from "node:util";
import { buyerCliArgs, composeEnv } from "./lib/compose.ts";
import { labPaths } from "./lib/paths.ts";
import { runFixed } from "./lib/run.ts";

/**
 * pnpm lab:buyer <status|purchase> — runs the buyer client once as a CLI in Compose, against the
 * daemon's own state volume. Use it with `pnpm lab:up --headless`; while the daemon holds its
 * lease the CLI refuses to act, so two buyers never run at once.
 */
const COMMANDS = ["status", "purchase"] as const;
const USAGE = "Usage: pnpm lab:buyer status | purchase --run <run-id>\n";

async function main(): Promise<number> {
  let command: (typeof COMMANDS)[number] | undefined;
  let runId: string | undefined;
  try {
    const { values, positionals } = parseArgs({
      args: process.argv.slice(2),
      options: { help: { type: "boolean", short: "h" }, run: { type: "string" } },
      strict: true,
      allowPositionals: true,
    });
    if (values.help) {
      process.stdout.write(USAGE);
      return 0;
    }
    command = positionals.length === 1 ? COMMANDS.find(candidate => candidate === positionals[0]) : undefined;
    runId = values.run;
    if (runId !== undefined && (command !== "purchase" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(runId))) command = undefined;
  } catch {
    command = undefined;
  }
  if (!command) {
    process.stderr.write(`lab:buyer: expected one command\n\n${USAGE}`);
    return 2;
  }
  const paths = labPaths();
  const result = await runFixed("docker", buyerCliArgs(paths, command, runId), { env: composeEnv(paths), inherit: true });
  if (result.failure === "not_found") {
    process.stderr.write("lab:buyer: Docker CLI not found\n");
    return 1;
  }
  return result.code ?? 1;
}

process.exitCode = await main();
