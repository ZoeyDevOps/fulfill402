import { COMPOSE_FILE, PROJECT_NAME, REPO_ROOT, type LabPaths } from "./paths.ts";

/** Profiles: the buyer daemon runs by default; the buyer CLI service only runs on request. */
export const BUYER_DAEMON_PROFILE = "buyer-daemon";
export const BUYER_CLI_PROFILE = "buyer-cli";

/** Arguments shared by every Compose call: fixed project, file and environment file. */
export function composeBase(paths: LabPaths): string[] {
  return ["compose", "--project-name", PROJECT_NAME, "--project-directory", REPO_ROOT, "--file", COMPOSE_FILE, "--env-file", paths.composeEnv];
}

/** The environment Compose needs to find the secret files when F402_LOCAL_DIR relocates them. */
export function composeEnv(paths: LabPaths, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...base, F402_LOCAL_DIR: paths.local };
}

/**
 * Starts the long-running services by name; PostgreSQL and the one-shot migrate step start as
 * their dependencies, gated by the health and successful-completion conditions in compose.yaml.
 */
export function upArgs(paths: LabPaths, options: { headless: boolean; waitTimeoutSeconds: number }): string[] {
  const profiles = options.headless ? [] : ["--profile", BUYER_DAEMON_PROFILE];
  const services = options.headless ? ["api", "worker"] : ["api", "worker", "buyer"];
  return [...composeBase(paths), ...profiles, "up", "--build", "--detach", "--wait", "--wait-timeout", String(options.waitTimeoutSeconds), ...services];
}

/** Headless mode stops and removes only the buyer daemon container; its volume stays. */
export function stopBuyerDaemonArgs(paths: LabPaths): string[] {
  return [...composeBase(paths), "--profile", BUYER_DAEMON_PROFILE, "rm", "--stop", "--force", "buyer"];
}

/** Stops every service of the project. Volumes are never removed: there is no -v here. */
export function downArgs(paths: LabPaths): string[] {
  return [...composeBase(paths), "--profile", BUYER_DAEMON_PROFILE, "--profile", BUYER_CLI_PROFILE, "down", "--remove-orphans"];
}

export function configArgs(paths: LabPaths): string[] {
  return [...composeBase(paths), "config", "--quiet"];
}

export function runningServicesArgs(paths: LabPaths): string[] {
  return [...composeBase(paths), "ps", "--status", "running", "--services"];
}

/** One run of the buyer client as a CLI on the daemon's state volume, without starting other services. */
export function buyerCliArgs(paths: LabPaths, command: "status" | "purchase", runId?: string): string[] {
  return [...composeBase(paths), "--profile", BUYER_CLI_PROFILE, "run", "--rm", "--no-deps", "buyer-cli", command,
    ...(runId ? ["--run", runId] : [])];
}
