import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { configArgs, composeEnv, runningServicesArgs } from "./compose.ts";
import { isPrivateDir, parseComposeEnv, profileProblem, readSecret, SECRET_SPECS } from "./files.ts";
import { PROJECT_NAME, type LabPaths } from "./paths.ts";
import type { Runner } from "./run.ts";

export type CheckStatus = "ok" | "warn" | "fail" | "skip";

export interface Check {
  id: string;
  status: CheckStatus;
  message: string;
}

export interface DoctorDeps {
  paths: LabPaths;
  run: Runner;
  nodeVersion: string;
  userAgent: string | undefined;
  /** Resolves true if the port can be bound on 127.0.0.1. */
  portFree(port: number): Promise<boolean>;
  env: NodeJS.ProcessEnv;
}

export const REQUIRED_NODE = { min: [24, 22, 0], belowMajor: 25 } as const;
export const REQUIRED_PNPM = "12.14.0";
const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.-]+)?$/;

function versionAtLeast(version: string, min: readonly number[]): boolean {
  const match = SEMVER.exec(version);
  if (!match) return false;
  const parts = match.slice(1, 4).map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (parts[i]! !== min[i]!) return parts[i]! > min[i]!;
  }
  return true;
}

/** A version printed by an external tool is shown only if it is a plain version string. */
function safeVersion(text: string): string | undefined {
  const value = text.trim();
  return SEMVER.test(value) ? value : undefined;
}

export function portFreeOnLoopback(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
}

/**
 * Every check reports a fixed message chosen here. Output from Docker or any other tool is never
 * repeated, so a credential or path in an error message cannot reach the terminal.
 */
export async function runDoctor(deps: DoctorDeps): Promise<Check[]> {
  const checks: Check[] = [];
  const add = (id: string, status: CheckStatus, message: string) => checks.push({ id, status, message });

  const nodeOk = versionAtLeast(deps.nodeVersion, REQUIRED_NODE.min) && Number(SEMVER.exec(deps.nodeVersion)?.[1]) < REQUIRED_NODE.belowMajor;
  add("node", nodeOk ? "ok" : "fail", nodeOk ? `Node.js ${safeVersion(deps.nodeVersion)}` : "Node.js >=24.22.0 <25 is required (see .node-version)");

  const pnpm = /(?:^|\s)pnpm\/(\S+)/.exec(deps.userAgent ?? "")?.[1];
  if (!pnpm) add("pnpm", "warn", `run through pnpm (pnpm lab:doctor) to check the pinned pnpm ${REQUIRED_PNPM}`);
  else add("pnpm", pnpm === REQUIRED_PNPM ? "ok" : "fail", pnpm === REQUIRED_PNPM ? `pnpm ${REQUIRED_PNPM}` : `pnpm ${REQUIRED_PNPM} is required (Corepack reads packageManager)`);

  let port: number | undefined;
  const secretsReady = SECRET_SPECS.every(spec => readSecret(deps.paths.secrets, spec) === "valid");
  if (!existsSync(deps.paths.composeEnv) || !secretsReady) {
    add("lab-files", "fail", "local settings or credentials are missing or malformed; run pnpm lab:init");
  } else {
    const settings = parseComposeEnv(readFileSync(deps.paths.composeEnv, "utf8"));
    if ("error" in settings) {
      add("lab-files", "fail", settings.error);
    } else {
      port = settings.port;
      const problem = profileProblem(settings.paymentsMode);
      add("profile", problem ? "fail" : "ok", problem ?? "simulated payments (no wallet, facilitator or RPC)");
      add(
        "lab-files",
        isPrivateDir(deps.paths.lab) && isPrivateDir(deps.paths.secrets) ? "ok" : "warn",
        isPrivateDir(deps.paths.lab) && isPrivateDir(deps.paths.secrets)
          ? "settings and credentials present; directories are owner-only"
          : "settings and credentials present, but .local/lab is readable by other users; restrict it to your account",
      );
    }
  }

  const env = composeEnv(deps.paths, deps.env);
  const docker = await deps.run("docker", ["version", "--format", "{{.Server.Version}}"], { env, timeoutMs: 20_000 });
  const dockerOk = docker.code === 0;
  if (docker.failure === "not_found") add("docker", "fail", "Docker CLI not found; install Docker Desktop (or Docker Engine) and rerun");
  else if (!dockerOk) add("docker", "fail", "Docker daemon is not reachable; start Docker Desktop (or the Docker service) and rerun");
  else add("docker", "ok", `Docker Engine ${safeVersion(docker.stdout) ?? "(version not shown)"}`);

  if (docker.failure === "not_found") {
    for (const id of ["compose", "compose-config"]) add(id, "skip", "needs the Docker CLI");
  } else {
    // The Compose plugin and the resolved model need only the CLI, not a running daemon.
    const compose = await deps.run("docker", ["compose", "version", "--short"], { env, timeoutMs: 20_000 });
    const composeVersion = compose.code === 0 ? safeVersion(compose.stdout) : undefined;
    const composeOk = composeVersion !== undefined && versionAtLeast(composeVersion, [2, 20, 0]);
    add("compose", composeOk ? "ok" : "fail", composeOk ? `Docker Compose ${composeVersion}` : "Docker Compose v2.20 or newer is required");
    if (port === undefined) {
      add("compose-config", "skip", "needs valid local settings");
    } else {
      const config = await deps.run("docker", configArgs(deps.paths), { env, timeoutMs: 30_000 });
      add("compose-config", config.code === 0 ? "ok" : "fail", config.code === 0 ? "compose.yaml and local settings resolve" : "compose.yaml or the local settings do not resolve; rerun pnpm lab:init");
    }
  }

  if (port === undefined) {
    add("port", "skip", "needs valid local settings");
  } else if (await deps.portFree(port)) {
    add("port", "ok", `127.0.0.1:${port} is free`);
  } else {
    const services = dockerOk ? await deps.run("docker", runningServicesArgs(deps.paths), { env, timeoutMs: 20_000 }) : undefined;
    const ours = services?.code === 0 && services.stdout.split(/\r?\n/).includes("api");
    add("port", ours ? "ok" : "fail", ours ? `127.0.0.1:${port} is in use by this lab's API` : `127.0.0.1:${port} is in use by another program; free it or change F402_HOST_PORT in .local/lab/compose.env`);
  }

  if (!dockerOk) {
    add("volumes", "skip", "needs a reachable Docker daemon");
    return checks;
  }
  const volumes = await deps.run("docker", ["volume", "ls", "--filter", `label=com.docker.compose.project=${PROJECT_NAME}`, "--format", "{{.Name}}"], { env, timeoutMs: 20_000 });
  if (volumes.code !== 0) {
    add("volumes", "fail", "cannot list Docker volumes");
  } else {
    const names = volumes.stdout.split(/\r?\n/).filter(name => /^fulfill402_[a-z0-9_-]+$/.test(name));
    add("volumes", "ok", names.length > 0 ? `retained volumes: ${names.join(", ")}` : "no lab volumes yet (first start creates them)");
  }
  return checks;
}

export function formatChecks(checks: readonly Check[]): string {
  const lines = checks.map(check => `  ${check.status.padEnd(4)}  ${check.id.padEnd(14)}  ${check.message}`);
  const failures = checks.filter(check => check.status === "fail").length;
  return `Fulfill402 lab doctor\n${lines.join("\n")}\n${failures === 0 ? "No problems found." : `${failures} problem(s) found.`}\n`;
}
