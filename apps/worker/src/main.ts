import { fork, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { createPool, waitForSchemaCompatibility } from "@fulfill402/db";
import { createLogger, loadWorkerConfig, logLevelFromEnv, onShutdown, runService } from "@fulfill402/runtime";
import { writeStatus, type WorkerStatus } from "./status.ts";

/**
 * Worker supervisor (M1). After the startup checks it starts the one fixed child entrypoint and
 * reports its state. There is no command channel and no crash control: M1 does not execute jobs.
 */
const CHILD_ENTRYPOINT = fileURLToPath(new URL("./child.ts", import.meta.url));
const HEARTBEAT_MS = 5000;
const READY_TIMEOUT_MS = 10_000;

const logger = createLogger("worker", logLevelFromEnv());

await runService(logger, async () => {
  const config = loadWorkerConfig();
  const pool = createPool(config.db, { applicationName: "fulfill402-worker", max: 2 });
  const schema = await waitForSchemaCompatibility(pool, config.db, {
    onWaiting: () => logger.warn({ event: "waiting_for_database" }, "database not reachable yet"),
  });
  // M1 needs the database only for the startup check.
  await pool.end();

  let state: WorkerStatus["state"] = "starting";
  let childState: WorkerStatus["childState"] = "starting";
  const report = () => writeStatus(config.statusFile, { state, childPid: child.pid ?? null, childState, schemaVersion: schema.schemaVersion });

  // Fixed path, no arguments, no inherited environment or exec flags.
  const child: ChildProcess = fork(CHILD_ENTRYPOINT, [], {
    execArgv: [],
    env: { NODE_ENV: process.env["NODE_ENV"] ?? "production" },
    serialization: "json",
    stdio: ["ignore", "inherit", "inherit", "ipc"],
  });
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
  const heartbeat = setInterval(report, HEARTBEAT_MS);

  onShutdown(logger, async () => {
    stopping = true;
    clearInterval(heartbeat);
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill("SIGTERM");
      await exited;
    }
    state = "stopped";
    report();
  });
  logger.info(
    { event: "worker_ready", childPid: child.pid, schemaVersion: schema.schemaVersion, execution: "not_implemented" },
    "worker supervisor idle: job execution is not implemented in M1",
  );
});
