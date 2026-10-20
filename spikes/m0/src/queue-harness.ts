import { fork, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";

export interface WorkerMessage {
  type: string;
  pid: number;
  at: number;
  jobId?: string;
  retryCount?: number;
  generation?: number;
  outcome?: string;
  message?: string;
}

export interface WorkerHandle {
  child: ChildProcess;
  messages: WorkerMessage[];
  waitFor(predicate: (message: WorkerMessage) => boolean, timeoutMs: number): Promise<WorkerMessage>;
  command(type: "continue" | "fail" | "shutdown"): void;
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null; at: number }>;
}

const WORKER_ENTRY = fileURLToPath(new URL("./queue-worker-child.ts", import.meta.url));

/** Starts the fixed worker entry point. No command, path, or argv comes from outside. */
export function spawnWorker(queue: string, pollingIntervalSeconds: number): WorkerHandle {
  const child = fork(WORKER_ENTRY, [], {
    execArgv: [],
    env: {
      ...process.env,
      QUEUE_NAME: queue,
      POLLING_INTERVAL_SECONDS: String(pollingIntervalSeconds),
    },
    stdio: ["ignore", "inherit", "inherit", "ipc"],
  });
  const messages: WorkerMessage[] = [];
  const listeners = new Set<(message: WorkerMessage) => void>();
  child.on("message", raw => {
    const message = raw as WorkerMessage;
    messages.push(message);
    for (const listener of listeners) listener(message);
  });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null; at: number }>(resolve =>
    child.once("exit", (code, signal) => resolve({ code, signal, at: Date.now() })),
  );

  return {
    child,
    messages,
    exited,
    waitFor(predicate, timeoutMs) {
      const seen = messages.find(predicate);
      if (seen) return Promise.resolve(seen);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          listeners.delete(listener);
          reject(new Error(`worker ${child.pid} did not report the expected message within ${timeoutMs} ms`));
        }, timeoutMs);
        const listener = (message: WorkerMessage) => {
          if (!predicate(message)) return;
          clearTimeout(timer);
          listeners.delete(listener);
          resolve(message);
        };
        listeners.add(listener);
      });
    },
    command(type) {
      if (child.connected) child.send({ type });
    },
  };
}

export async function stopWorker(worker: WorkerHandle): Promise<void> {
  if (worker.child.exitCode !== null || worker.child.signalCode !== null) return;
  worker.command("shutdown");
  const timeout = setTimeout(() => worker.child.kill("SIGKILL"), 10_000);
  await worker.exited;
  clearTimeout(timeout);
}
