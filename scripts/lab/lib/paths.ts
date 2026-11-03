import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
export const COMPOSE_FILE = join(REPO_ROOT, "compose.yaml");
export const PROJECT_NAME = "fulfill402";

/**
 * Ignored local state. F402_LOCAL_DIR (absolute) relocates it, which tests use to stay out of the
 * real .local directory; Compose reads the same variable to find the secret files.
 */
export function localDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env["F402_LOCAL_DIR"];
  if (override) {
    if (!isAbsolute(override)) throw new Error("F402_LOCAL_DIR must be an absolute path");
    return resolve(override);
  }
  return join(REPO_ROOT, ".local");
}

export interface LabPaths {
  local: string;
  lab: string;
  secrets: string;
  composeEnv: string;
  buyerState: string;
}

export function labPaths(env: NodeJS.ProcessEnv = process.env): LabPaths {
  const local = localDir(env);
  const lab = join(local, "lab");
  return {
    local,
    lab,
    secrets: join(lab, "secrets"),
    composeEnv: join(lab, "compose.env"),
    // Host-side state for running the buyer CLI outside Compose; the daemon uses a named volume.
    buyerState: join(local, "buyer"),
  };
}

/** For messages: paths relative to the repository when they are inside it. */
export function display(path: string): string {
  return path.startsWith(REPO_ROOT) ? path.slice(REPO_ROOT.length) : path;
}
