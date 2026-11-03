import { parseArgs } from "node:util";
import { composeEnv, downArgs } from "./lib/compose.ts";
import { labPaths } from "./lib/paths.ts";
import { runFixed } from "./lib/run.ts";

/**
 * pnpm lab:down — stops and removes the lab's containers and network. Named volumes (database and
 * buyer state) and .local files are kept; destroying them is a separate, explicit reset that this
 * milestone does not provide.
 */
const USAGE = "Usage: pnpm lab:down\n\nStops the lab. Volumes and local state are always kept.\n";

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  if (args.some(arg => ["-v", "--volumes", "--rmi"].includes(arg) || arg.startsWith("--volumes="))) {
    process.stderr.write("lab:down never removes volumes or images; a destructive reset is a separate command and is not part of M1\n");
    return 2;
  }
  try {
    const { values } = parseArgs({ args, options: { help: { type: "boolean", short: "h" } }, strict: true, allowPositionals: false });
    if (values.help) {
      process.stdout.write(USAGE);
      return 0;
    }
  } catch {
    process.stderr.write(`lab:down: unexpected argument\n\n${USAGE}`);
    return 2;
  }
  const paths = labPaths();
  const result = await runFixed("docker", downArgs(paths), { env: composeEnv(paths), inherit: true });
  if (result.failure === "not_found") {
    process.stderr.write("lab:down: Docker CLI not found\n");
    return 1;
  }
  if (result.code !== 0) {
    process.stderr.write("lab:down: Compose reported an error; see the output above\n");
    return 1;
  }
  process.stdout.write("Lab stopped. Named volumes (database, buyer state) and .local files were kept.\n");
  return 0;
}

process.exitCode = await main();
