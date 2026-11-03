import { parseArgs } from "node:util";

export const COMMANDS = ["status", "purchase", "daemon", "healthcheck"] as const;
export type Command = (typeof COMMANDS)[number] | "help";

export const USAGE = `Usage: buyer <command>

Commands:
  status       Show payment mode, daemon and buyer lock state, journal entry count and API health
  purchase     Admit one simulated purchase using a retained private journal (--run required)
  daemon       Run the idle buyer daemon; it excludes a CLI buyer
  healthcheck  Exit 0 when a live daemon holds the buyer lock

Options:
  -h, --help   Show this help
  --run ID     Existing simulated run for purchase (or BUYER_RUN_ID)
`;

/**
 * Parses a fixed command set. Errors never repeat the arguments, so a mistyped credential is not
 * echoed to the terminal or a log.
 */
export function parseCommand(argv: readonly string[]): { command: Command; runId?: string } | { error: string } {
  let parsed;
  try {
    parsed = parseArgs({ args: [...argv], options: { help: { type: "boolean", short: "h" }, run: { type: "string" } }, allowPositionals: true, strict: true });
  } catch {
    return { error: "unknown option" };
  }
  if (parsed.values.help) return { command: "help" };
  if (parsed.positionals.length !== 1) return { error: parsed.positionals.length === 0 ? "missing command" : "too many arguments" };
  const command = COMMANDS.find(candidate => candidate === parsed.positionals[0]);
  if (!command) return { error: "unknown command" };
  const runId = parsed.values.run;
  if (runId !== undefined && (command !== "purchase" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(runId))) return { error: "invalid run option" };
  return { command, ...(runId ? { runId } : {}) };
}
