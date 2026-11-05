import { createLogger, loadDatasetFixture, loadWorkerConfig, logLevelFromEnv } from "@fulfill402/runtime";
import { startConsumer } from "./consumer.ts";

/**
 * The fixed worker child. The supervisor starts only this file, with no arguments and only the
 * database and log settings (the password stays in its secret file); it accepts no commands. It
 * consumes report notifications and executes them with fenced publication.
 */
if (!process.send) {
  console.error("the worker child must be started by the worker supervisor");
  process.exit(2);
}

const logger = createLogger("worker-child", logLevelFromEnv());
const config = loadWorkerConfig();
const consumer = await startConsumer({
  db: config.db,
  dataset: loadDatasetFixture().bytes,
  applicationName: "fulfill402-worker-child",
  onOutcome: (delivery, outcome) =>
    logger.info({ event: "delivery_handled", outcome: outcome.kind, queueRetryCount: delivery.retryCount }, "delivery handled"),
});
process.send({ type: "ready", execution: "durable" });

// The supervisor owns this process; without it there is nothing to report to.
const stop = () => {
  void consumer.stop().finally(() => process.exit(0));
};
process.on("disconnect", stop);
process.on("SIGTERM", stop);
