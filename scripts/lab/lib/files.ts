import { randomBytes } from "node:crypto";
import { chmodSync, closeSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";

/**
 * The credentials lab:init creates. Values come from the OS random generator and contain only
 * characters that need no quoting anywhere. Existing files are never rewritten.
 */
export interface SecretSpec {
  name: string;
  purpose: string;
  generate(): string;
  pattern: RegExp;
  /**
   * Compose bind-mounts file secrets with their host mode, and the services run as a non-root
   * user, so a mounted secret must be readable by others; the owner-only directory around it is
   * what keeps other host accounts out. Secrets no container mounts stay owner-only.
   */
  mountedInContainers: boolean;
}

const hex = (bytes: number) => randomBytes(bytes).toString("hex");

export const SECRET_SPECS: readonly SecretSpec[] = [
  { name: "postgres_superuser_password", purpose: "PostgreSQL administrative role (migration step only)", generate: () => hex(32), pattern: /^[0-9a-f]{64}$/, mountedInContainers: true },
  { name: "db_migrator_password", purpose: "migration role", generate: () => hex(32), pattern: /^[0-9a-f]{64}$/, mountedInContainers: true },
  { name: "db_runtime_password", purpose: "runtime role used by the API and worker", generate: () => hex(32), pattern: /^[0-9a-f]{64}$/, mountedInContainers: true },
  { name: "operator_bootstrap_code", purpose: "local operator login", generate: () => hex(16), pattern: /^[0-9a-f]{32}$/, mountedInContainers: true },
  { name: "buyer_api_token", purpose: "buyer bearer credential", generate: () => `f402_buyer_${hex(32)}`, pattern: /^f402_buyer_[0-9a-f]{64}$/, mountedInContainers: true },
];

/** M2 mounts existing auth credentials too. Preserve bytes; upgrade only their contained file mode. */
export function prepareMountedSecret(path: string): boolean {
  try {
    const entry = lstatSync(path);
    if (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1) return false;
    if (process.platform !== "win32") chmodSync(path, 0o644);
    return true;
  } catch { return false; }
}

export const DEFAULT_HOST_PORT = 3402;

export const DEFAULT_COMPOSE_ENV = `# Fulfill402 local lab settings, created by pnpm lab:init. Not secret: credentials live in secrets/.
# The API is published on 127.0.0.1 only. PAYMENTS_MODE must stay simulated in this build.
F402_HOST_PORT=${DEFAULT_HOST_PORT}
PAYMENTS_MODE=simulated
`;

export type WriteOutcome = "created" | "kept";

/**
 * Publishes `content` at `path` only if nothing exists there: the content is written and synced to
 * a private temporary file first, then hard-linked into place, which fails rather than replacing an
 * existing file. A crash leaves either no file or a complete one, never a truncated credential.
 */
export function writeIfAbsent(path: string, content: string, mode: number): WriteOutcome {
  const temporary = `${path}.${process.pid}.${hex(4)}.tmp`;
  const fd = openSync(temporary, "wx", mode);
  try {
    writeSync(fd, content);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    chmodSync(temporary, mode);
    linkSync(temporary, path);
    return "created";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return "kept";
    throw error;
  } finally {
    unlinkSync(temporary);
  }
}

/** Creates a directory if missing and restricts it to the owner where the platform supports it. */
export function ensurePrivateDir(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") chmodSync(path, 0o700);
}

export function isPrivateDir(path: string): boolean {
  if (process.platform === "win32") return true;
  return (statSync(path).mode & 0o077) === 0;
}

export function readSecret(dir: string, spec: SecretSpec): "valid" | "missing" | "malformed" {
  let text: string;
  try {
    text = readFileSync(join(dir, spec.name), "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "malformed";
  }
  return spec.pattern.test(text.replace(/\r?\n$/, "")) ? "valid" : "malformed";
}

export interface ComposeSettings {
  port: number;
  paymentsMode: string;
}

/** Parses compose.env (KEY=VALUE lines). Unknown keys are refused so a typo cannot pass silently. */
export function parseComposeEnv(text: string): ComposeSettings | { error: string } {
  const values = new Map<string, string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const match = /^([A-Z][A-Z0-9_]*)=([A-Za-z0-9._-]*)$/.exec(line);
    if (!match) return { error: "compose.env has a line that is not KEY=VALUE" };
    if (match[1] !== "F402_HOST_PORT" && match[1] !== "PAYMENTS_MODE") return { error: "compose.env has an unknown setting" };
    values.set(match[1], match[2]!);
  }
  const port = Number(values.get("F402_HOST_PORT") ?? DEFAULT_HOST_PORT);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return { error: "F402_HOST_PORT must be an integer from 1024 to 65535" };
  return { port, paymentsMode: values.get("PAYMENTS_MODE") ?? "simulated" };
}

/** The profile check doctor and up share; it never repeats the configured value. */
export function profileProblem(mode: string): string | undefined {
  if (mode === "simulated") return undefined;
  if (mode === "base-sepolia") return "PAYMENTS_MODE=base-sepolia is not available in this build; use simulated";
  return "PAYMENTS_MODE must be simulated; mainnet and other networks are not supported";
}
