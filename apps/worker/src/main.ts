import { fork, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { isSafeError, parseLabControls } from "@fulfill402/contracts";
import { cancelControl, consumeControl, createPool, openReportQueue, parkedForCrash, pendingControls, recordCrash, waitForSchemaCompatibility } from "@fulfill402/db";
import { createLogger, loadWorkerConfig, logLevelFromEnv, onShutdown, runService } from "@fulfill402/runtime";
import { dispatchOutbox } from "./dispatcher.ts";
import { ExhaustionSweeper } from "./executor.ts";
import { writeStatus, type WorkerStatus } from "./status.ts";

/**
 * Worker host (supervisor). After the startup checks it runs the admission outbox dispatcher, the
 * exhausted-job sweep and pg-boss supervision (retry of expired and heartbeat-lost jobs), and it
 * starts the one fixed child that executes jobs. There is no command channel. With lab controls
 * enabled (M4, ADR-053) it also applies two fixed durable commands: crash_worker kills its own child
 * (SIGKILL) once that child has parked at the armed persisted barrier, and records the exit it
 * observed; restart_recover starts a new child from the same fixed entrypoint. It never accepts a
 * command line, PID, path or URL, and it never touches any process but its own child.
 */
const CHILD_ENTRYPOINT = fileURLToPath(new URL("./child.ts", import.meta.url));
// SYSTEMROOT only matters on Windows, where sockets cannot start without it.
const CHILD_ENV = ["SYSTEMROOT", "LOG_LEVEL", "PAYMENTS_MODE", "DB_HOST", "DB_PORT", "DB_NAME", "DB_USER", "DB_PASSWORD_FILE", "WORKER_STATUS_FILE",
  "LAB_CONTROLS_ENABLED", "LAB_BARRIER_TIMEOUT_MS"];
const LAB_POLL_MS = 100;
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

  const lab = parseLabControls(process.env);
  let state: WorkerStatus["state"] = "starting";
  let childState: WorkerStatus["childState"] = "starting";
  let child!: ChildProcess;
  let childSequence = 0;
  let stopping = false;
  // The child this supervisor killed on a crash_worker control; its exit is expected and recorded.
  let killedByControl: ChildProcess | undefined;
  const report = () => writeStatus(config.statusFile, { state, childPid: child.pid ?? null, childState, schemaVersion: schema.schemaVersion });
  const alive = (target: ChildProcess) => target.exitCode === null && target.signalCode === null;

  // Fixed path, no arguments, no exec flags; only database, log and lab settings are passed on.
  const env: Record<string, string> = { NODE_ENV: process.env["NODE_ENV"] ?? "production" };
  for (const key of CHILD_ENV) {
    const value = process.env[key];
    if (value) env[key] = value;
  }
  const startChild = async (): Promise<ChildProcess> => {
    const started: ChildProcess = fork(CHILD_ENTRYPOINT, [], { execArgv: [], env, serialization: "json", stdio: ["ignore", "inherit", "inherit", "ipc"] });
    child = started;
    childSequence += 1;
    childState = "starting";
    started.on("exit", (code, signal) => {
      const expected = stopping || started === killedByControl;
      if (started === child) childState = "exited";
      logger.warn({ event: "worker.process_exited", pid: started.pid, code, signal, expected }, "worker child exited");
      if (!expected) {
        state = "failed";
        report();
        process.exit(1);
      }
    });
    const ready = once(started, "message").then(([message]) => (message as { type?: string }).type === "ready");
    const timeout = new Promise<boolean>(resolve => setTimeout(() => resolve(false), READY_TIMEOUT_MS).unref());
    if (!(await Promise.race([ready, timeout]))) throw new Error("worker child did not report ready");
    childState = "ready";
    return started;
  };
  await startChild();
  state = "idle";
  report();

  /** One pass over the two fixed supervisor commands. */
  const labPass = async () => {
    const parked = await parkedForCrash(pool);
    if (parked && alive(child)) {
      const target = child;
      const sequence = childSequence;
      killedByControl = target;
      const exited = once(target, "exit") as Promise<[number | null, NodeJS.Signals | null]>;
      target.kill("SIGKILL");
      const [exitCode, exitSignal] = await exited;
      await recordCrash(pool, parked, { childPid: target.pid!, childSequence: sequence, exitCode, exitSignal });
      report();
      logger.warn({ event: "lab_child_killed", checkpoint: parked.checkpoint, generation: parked.generation, childSequence: sequence, exitCode, exitSignal },
        "lab control killed the worker child at its barrier");
    }
    for (const { runId } of await pendingControls(pool, "restart_recover")) {
      if (alive(child)) {
        await cancelControl(pool, runId, "restart_recover", "supervisor", "child_running");
        continue;
      }
      const started = await startChild();
      report();
      await consumeControl(pool, runId, "restart_recover", "supervisor", { childPid: started.pid!, childSequence });
      logger.info({ event: "lab_child_started", childSequence }, "lab control started a new worker child");
    }
  };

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
    ...(lab.enabled ? [every("lab_controls", LAB_POLL_MS, labPass)] : []),
  ];

  onShutdown(logger, async () => {
    stopping = true;
    timers.forEach(timer => clearInterval(timer));
    if (alive(child)) {
      const exited = once(child, "exit");
      child.kill("SIGTERM");
      await exited;
    }
    await queue.stop();
    await pool.end().catch(() => undefined);
    state = "stopped";
    report();
  });
  logger.info({ event: "worker_ready", childPid: child.pid, schemaVersion: schema.schemaVersion, execution: "durable", labControls: lab.enabled ? "enabled" : "disabled" }, "worker host dispatching and executing");
});
