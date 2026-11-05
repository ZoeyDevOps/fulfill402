import { loadDatasetFixture, loadWorkerConfig } from "@fulfill402/runtime";
import { startConsumer } from "../../src/consumer.ts";

/**
 * Test child for the real process-death test (T07): the production consumer and executor, which
 * report each committed checkpoint to the parent and, when asked, stop at one for ever so that the
 * parent can kill the process there.
 */
const pauseAt = process.env["F402_TEST_PAUSE_AT"];
const config = loadWorkerConfig();
await startConsumer({
  db: config.db,
  dataset: loadDatasetFixture().bytes,
  applicationName: "f402-test-worker-child",
  onOutcome: (delivery, outcome) => process.send?.({ type: "outcome", outcome, retryCount: delivery.retryCount }),
  hooks: {
    atCheckpoint: async (name, claim) => {
      process.send?.({ type: "checkpoint", name, generation: claim.generation, retryCount: claim.delivery.retryCount });
      if (name === pauseAt) await new Promise(() => undefined);
    },
  },
});
process.send?.({ type: "ready" });
