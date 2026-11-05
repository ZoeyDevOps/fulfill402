import { parseLabControls } from "@fulfill402/contracts";
import { awaitRelease, createPool, reachBarrier } from "@fulfill402/db";
import { createLogger, loadDatasetFixture, loadWorkerConfig, logLevelFromEnv } from "@fulfill402/runtime";
import { startConsumer } from "./consumer.ts";
import type { ExecutorHooks } from "./executor.ts";

/**
 * The fixed worker child. The supervisor starts only this file, with no arguments and only the
 * database and log settings (the password stays in its secret file); it accepts no commands. It
 * consumes report notifications and executes them with fenced publication. With lab controls
 * enabled (M4), a worker checkpoint armed by a PENDING crash_worker command becomes a persisted
 * barrier: the child records it as reached and waits for its one release; the supervisor, not the
 * child, decides to kill it there.
 */
if (!process.send) {
  console.error("the worker child must be started by the worker supervisor");
  process.exit(2);
}

const logger = createLogger("worker-child", logLevelFromEnv());
const config = loadWorkerConfig();
const lab = parseLabControls(process.env);
// Set by the supervisor for this child only; persisted with its barriers so no other child is killed for them.
const incarnation = process.env["WORKER_CHILD_INCARNATION"];
const labPool = lab.enabled ? createPool(config.db, { applicationName: "fulfill402-worker-lab", max: 1 }) : undefined;
const hooks: ExecutorHooks | undefined = labPool && {
  async atCheckpoint(name, claim) {
    const barrier = await reachBarrier(labPool, { runId: claim.runId, actor: "worker", name, generation: claim.generation,
      control: "crash_worker", orderId: claim.orderId, ...(incarnation ? { owner: incarnation } : {}) });
    if (!barrier) return;
    logger.info({ event: "lab_barrier_parked", checkpoint: name, generation: claim.generation }, "parked at a lab barrier");
    const outcome = await awaitRelease(labPool, claim.runId, barrier, name, lab.barrierTimeoutMs);
    logger.info({ event: "lab_barrier_released", checkpoint: name, outcome }, "lab barrier released");
  },
};
const consumer = await startConsumer({
  db: config.db,
  dataset: loadDatasetFixture().bytes,
  applicationName: "fulfill402-worker-child",
  ...(hooks ? { hooks } : {}),
  onOutcome: (delivery, outcome) =>
    logger.info({ event: "delivery_handled", outcome: outcome.kind, queueRetryCount: delivery.retryCount }, "delivery handled"),
});
process.send({ type: "ready", execution: "durable" });

// The supervisor owns this process; without it there is nothing to report to.
const stop = () => {
  void consumer.stop().then(() => labPool?.end()).finally(() => process.exit(0));
};
process.on("disconnect", stop);
process.on("SIGTERM", stop);
