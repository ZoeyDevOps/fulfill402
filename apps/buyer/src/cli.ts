import { parseArgs } from "node:util";

export const COMMANDS = ["status", "purchase", "daemon", "healthcheck"] as const;
export type Command = (typeof COMMANDS)[number] | "help";

export const USAGE = `Usage: buyer <command>

Commands:
  status       Show payment mode, daemon and buyer lock state, journal entry count and API health
  purchase     Purchase the fixed report (not implemented in M1)
  daemon       Run the buyer daemon (idle in M1; it holds the buyer lock that excludes a CLI buyer)
  healthcheck  Exit 0 when a live daemon holds the buyer lock

Options:
  -h, --help   Show this help
`;

/**
 * Parses a fixed command set. Errors never repeat the arguments, so a mistyped credential is not
 * echoed to the terminal or a log.
 */
export function parseCommand(argv: readonly string[]): { command: Command } | { error: string } {
  let parsed;
  try {
    parsed = parseArgs({ args: [...argv], options: { help: { type: "boolean", short: "h" } }, allowPositionals: true, strict: true });
  } catch {
    return { error: "unknown option" };
  }
  if (parsed.values.help) return { command: "help" };
  if (parsed.positionals.length !== 1) return { error: parsed.positionals.length === 0 ? "missing command" : "too many arguments" };
  const command = COMMANDS.find(candidate => candidate === parsed.positionals[0]);
  return command ? { command } : { error: "unknown command" };
}
