import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  DEFAULT_COMPOSE_ENV,
  ensurePrivateDir,
  parseComposeEnv,
  profileProblem,
  prepareMountedSecret,
  readSecret,
  SECRET_SPECS,
  writeIfAbsent,
} from "./lib/files.ts";
import { display, labPaths } from "./lib/paths.ts";

/**
 * pnpm lab:init — creates missing local configuration and credentials, and nothing else. It is
 * idempotent: existing files are kept byte for byte (a malformed one is reported, not replaced),
 * buyer state is never touched, and no value is ever printed.
 *
 * Secrets that Compose mounts are readable by the containers' non-root user (Compose keeps the
 * host file mode); the owner-only directory around them keeps other host accounts out. The rest
 * are owner-only files.
 */
const USAGE = "Usage: pnpm lab:init\n\nCreates missing ignored local settings and credentials under .local/. Never overwrites.\n";

function main(): number {
  try {
    const { values } = parseArgs({ args: process.argv.slice(2), options: { help: { type: "boolean", short: "h" } }, strict: true, allowPositionals: false });
    if (values.help) {
      process.stdout.write(USAGE);
      return 0;
    }
  } catch {
    process.stderr.write(`lab:init: unexpected argument\n\n${USAGE}`);
    return 2;
  }

  const paths = labPaths();
  ensurePrivateDir(paths.local);
  ensurePrivateDir(paths.lab);
  ensurePrivateDir(paths.secrets);
  // Host-side buyer state for the headless CLI; existing contents (its journal) are never touched.
  ensurePrivateDir(paths.buyerState);

  const lines: string[] = [];
  let problems = 0;
  for (const spec of SECRET_SPECS) {
    const path = join(paths.secrets, spec.name);
    const state = readSecret(paths.secrets, spec);
    if (state === "missing" && writeIfAbsent(path, `${spec.generate()}\n`, spec.mountedInContainers ? 0o644 : 0o600) === "created") {
      lines.push(`created  ${display(path)}  (${spec.purpose})`);
    } else if (readSecret(paths.secrets, spec) === "valid" && (!spec.mountedInContainers || prepareMountedSecret(path))) {
      lines.push(`kept     ${display(path)}`);
    } else {
      problems += 1;
      lines.push(`PROBLEM  ${display(path)} exists but is not in the expected format; it was left unchanged. Fix or remove it, then rerun.`);
    }
  }

  const envState = writeIfAbsent(paths.composeEnv, DEFAULT_COMPOSE_ENV, 0o600);
  const settings = parseComposeEnv(readFileSync(paths.composeEnv, "utf8"));
  if ("error" in settings) {
    problems += 1;
    lines.push(`PROBLEM  ${display(paths.composeEnv)}: ${settings.error}; it was left unchanged.`);
  } else {
    const profile = profileProblem(settings.paymentsMode);
    if (profile) {
      problems += 1;
      lines.push(`PROBLEM  ${display(paths.composeEnv)}: ${profile}; it was left unchanged.`);
    } else {
      lines.push(`${envState === "created" ? "created" : "kept   "}  ${display(paths.composeEnv)}  (loopback port ${settings.port}, simulated payments)`);
    }
  }
  lines.push(`ready    ${display(paths.buyerState)}  (buyer CLI state; existing files untouched)`);

  process.stdout.write(`Fulfill402 lab init\n${lines.map(line => `  ${line}`).join("\n")}\n`);
  if (problems > 0) {
    process.stdout.write(`${problems} problem(s); nothing was overwritten.\n`);
    return 1;
  }
  process.stdout.write("Local settings are ready. Values are stored only in the files above and are never printed.\nNext: pnpm lab:doctor\n");
  return 0;
}

process.exitCode = main();
