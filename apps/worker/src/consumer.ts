import { createPool, openReportQueue, type ConnectionInfo, type Delivery } from "@fulfill402/db";
import { Executor, type DeliveryOutcome, type ExecutorHooks } from "./executor.ts";

export interface ConsumerOptions {
  db: ConnectionInfo;
  dataset: Uint8Array;
  applicationName: string;
  hooks?: ExecutorHooks;
  onOutcome?(delivery: Delivery, outcome: DeliveryOutcome): void;
}

/**
 * Consumes report notifications and executes each with the fenced executor. Used by the fixed
 * worker child; it never supervises the queue (the worker host does).
 */
export async function startConsumer(options: ConsumerOptions): Promise<{ stop(): Promise<void> }> {
  const pool = createPool(options.db, { applicationName: options.applicationName, max: 2 });
  const queue = await openReportQueue(options.db, options.applicationName);
  const executor = new Executor({ pool, dataset: options.dataset, ...(options.hooks ? { hooks: options.hooks } : {}) });
  await queue.consume(async delivery => {
    // Execute first, unconditionally: an optional call would skip evaluating its arguments.
    const outcome = await executor.deliver(delivery);
    options.onOutcome?.(delivery, outcome);
  });
  return {
    async stop() {
      await queue.stop();
      await pool.end().catch(() => undefined);
    },
  };
}
