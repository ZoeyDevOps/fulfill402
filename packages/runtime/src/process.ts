import type { Logger } from "pino";
import { errorFields } from "./logger.ts";

/**
 * Runs a service's startup. A failure is logged as a safe code and the process exits with status
 * 1 (even with pools or timers open) instead of serving in a half-checked state.
 */
export async function runService(logger: Logger, start: () => Promise<void>): Promise<void> {
  try {
    await start();
  } catch (error) {
    logger.fatal({ event: "startup_failed", ...errorFields(error) }, "startup refused");
    process.exit(1);
  }
}

/** Calls `stop` once on SIGTERM or SIGINT, then exits. A second signal exits immediately. */
export function onShutdown(logger: Logger, stop: () => Promise<void>): void {
  let stopping = false;
  const handler = (signal: NodeJS.Signals) => {
    if (stopping) process.exit(1);
    stopping = true;
    logger.info({ event: "shutdown", signal }, "stopping");
    stop().then(
      () => process.exit(0),
      error => {
        logger.error({ event: "shutdown_failed", ...errorFields(error) }, "shutdown failed");
        process.exit(1);
      },
    );
  };
  process.on("SIGTERM", handler);
  process.on("SIGINT", handler);
}
