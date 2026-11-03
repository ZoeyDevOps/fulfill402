import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** What the supervisor reports about itself and its child; read by the container health check. */
export interface WorkerStatus {
  service: "fulfill402-worker";
  state: "starting" | "idle" | "stopped" | "failed";
  execution: "not_implemented";
  childPid: number | null;
  childState: "starting" | "ready" | "exited";
  schemaVersion: number | null;
  updatedAt: string;
}

/** Fresh status means the supervisor wrote it within this window (it writes every 5 s). */
export const STATUS_MAX_AGE_MS = 20_000;

export function writeStatus(file: string, status: Omit<WorkerStatus, "service" | "execution" | "updatedAt">): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const document: WorkerStatus = { service: "fulfill402-worker", execution: "not_implemented", ...status, updatedAt: new Date().toISOString() };
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(document)}\n`, { mode: 0o600 });
  renameSync(temporary, file);
}

export function readStatus(file: string): WorkerStatus | null {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as WorkerStatus;
  } catch {
    return null;
  }
}

/** Healthy: a fresh report of an idle supervisor whose fixed child is running. */
export function isHealthy(status: WorkerStatus | null, now = Date.now()): boolean {
  if (!status) return false;
  const age = now - Date.parse(status.updatedAt);
  return status.state === "idle" && status.childState === "ready" && status.childPid !== null && age >= 0 && age <= STATUS_MAX_AGE_MS;
}
