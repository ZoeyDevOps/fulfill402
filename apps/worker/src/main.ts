import { fork, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { isSafeError } from "@fulfill402/contracts";
import { createPool, openReportQueue, waitForSchemaCompatibility } from "@fulfill402/db";
import { createLogger, loadWorkerConfig, logLevelFromEnv, onShutdown, runService } from "@fulfill402/runtime";
import { dispatchOutbox } from "./dispatcher.ts";
import { ExhaustionSweeper } from "./executor.ts";
import { writeStatus, type WorkerStatus } from "./status.ts";

/**
 * Worker host (supervisor). After the startup checks it runs the admission outbox dispatcher, the
 * exhausted-job sweep and pg-boss supervision (retry of expired and heartbeat-lost jobs), and it
 * starts the one fixed child that executes jobs. There is no command channel and no crash control.
 */
const CHILD_ENTRYPOINT = fileURLToPath(new URL("./child.ts", import.meta.url));
// SYSTEMROOT only matters on Windows, where sockets cannot start without it.
const CHILD_ENV = ["SYSTEMROOT", "LOG_LEVEL", "PAYMENTS_MODE", "DB_HOST", "DB_PORT", "DB_NAME", "DB_USER", "DB_PASSWORD_FILE", "WORKER_STATUS_FILE"];
const HEARTBEAT_MS = 5000;
const READY_TIMEOUT_MS = 10_000;
const DISPATCH_INTERVAL_MS = 1000;
const SWEEP_INTERVAL_MS = 5000;

const logger = createLogger("worker", logLevelFromEnv());

await runService(logger, async () => {
  const config = loadWorkerConfig();
  const pool = createPool(config.db, { applicationName: "fulfill402-worker", max: 2 });
  const schema = await waitForSchemaCompatibility(pool, config.db, {
    onWaiting: () => logger.warn({ event: "waiting_for_database" }, "database not reachable yet"),
  });
  const queue = await openReportQueue(config.db, "fulfill402-worker-host", { supervise: true });
  const sweeper = new ExhaustionSweeper({ pool, queue });

  let state: WorkerStatus["state"] = "starting";
  let childState: WorkerStatus["childState"] = "starting";
  const report = () => writeStatus(config.statusFile, { state, childPid: child.pid ?? null, childState, schemaVersion: schema.schemaVersion });

  // Fixed path, no arguments, no exec flags; only database and log settings are passed on.
  const env: Record<string, string> = { NODE_ENV: process.env["NODE_ENV"] ?? "production" };
  for (const key of CHILD_ENV) {
    const value = process.env[key];
    if (value) env[key] = value;
  }
  const child: ChildProcess = fork(CHILD_ENTRYPOINT, [], { execArgv: [], env, serialization: "json", stdio: ["ignore", "inherit", "inherit", "ipc"] });
  let stopping = false;
  child.on("exit", (code, signal) => {
    childState = "exited";
    logger.warn({ event: "worker.process_exited", pid: child.pid, code, signal, expected: stopping }, "worker child exited");
    if (!stopping) {
      state = "failed";
      report();
      process.exit(1);
    }
  });

  const ready = once(child, "message").then(([message]) => (message as { type?: string }).type === "ready");
  const timeout = new Promise<boolean>(resolve => setTimeout(() => resolve(false), READY_TIMEOUT_MS).unref());
  if (!(await Promise.race([ready, timeout]))) throw new Error("worker child did not report ready");
  childState = "ready";
  state = "idle";
  report();

  // Each periodic task runs one pass at a time; a failed pass is logged by its code and retried later.
  const every = (name: string, ms: number, work: () => Promise<unknown>) => {
    let busy = false;
    return setInterval(() => {
      if (busy) return;
      busy = true;
      work()
        .catch(error => logger.warn({ event: `${name}_failed`, code: isSafeError(error) ? error.code : "internal" }, `${name} pass failed`))
        .finally(() => {
          busy = false;
        });
    }, ms);
  };
  const timers = [
    setInterval(report, HEARTBEAT_MS),
    every("dispatch", DISPATCH_INTERVAL_MS, () => dispatchOutbox({ pool, queue })),
    every("exhaustion_sweep", SWEEP_INTERVAL_MS, () => sweeper.pass()),
  ];

  onShutdown(logger, async () => {
    stopping = true;
    timers.forEach(timer => clearInterval(timer));
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill("SIGTERM");
      await exited;
    }
    await queue.stop();
    await pool.end().catch(() => undefined);
    state = "stopped";
    report();
  });
  logger.info({ event: "worker_ready", childPid: child.pid, schemaVersion: schema.schemaVersion, execution: "durable" }, "worker host dispatching and executing");
});
