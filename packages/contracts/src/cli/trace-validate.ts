import { readFileSync, statSync } from "node:fs";
import { parseArgs } from "node:util";
import { LIMITS } from "../constants.ts";
import { validateTrace } from "../trace.ts";

/**
 * pnpm trace:validate -- PATH [--run RUN_ID] — checks an exported fulfill402.trace.v1 file: size bound
 * (before reading), JSON, version, exact shape, shared allowlist, run identity, gapless sequence and a
 * scan of the bytes for credential, URL and path shapes. Prints the rule and location of the first
 * failure, never a value. Exit 0 valid, 1 invalid, 2 usage.
 */
const USAGE = "Usage: pnpm trace:validate -- PATH [--run RUN_ID]\n";

function main(): number {
  let path: string;
  let runId: string | undefined;
  try {
    const { values, positionals } = parseArgs({ args: process.argv.slice(2).filter(arg => arg !== "--"), options: { run: { type: "string" } }, allowPositionals: true, strict: true });
    if (positionals.length !== 1) throw new Error("one path");
    path = positionals[0]!;
    runId = values.run;
  } catch {
    process.stderr.write(USAGE);
    return 2;
  }
  let text: string;
  try {
    if (statSync(path).size > LIMITS.traceExportBytes) { process.stdout.write("trace:validate: invalid (too_large at file)\n"); return 1; }
    text = readFileSync(path, "utf8");
  } catch {
    process.stderr.write("trace:validate: the file cannot be read\n");
    return 2;
  }
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { process.stdout.write("trace:validate: invalid (not_json at file)\n"); return 1; }
  const checked = validateTrace(parsed, { text, ...(runId === undefined ? {} : { runId }) });
  if (!checked.ok) { process.stdout.write(`trace:validate: invalid (${checked.reason} at ${checked.at})\n`); return 1; }
  const { trace } = checked;
  process.stdout.write(`trace:validate: valid ${trace.schemaVersion} run ${trace.runId} (${trace.paymentMode}, ${trace.runState}), ${trace.eventCount} events, seq 1..${trace.lastSeq}\n`);
  return 0;
}

process.exitCode = main();
