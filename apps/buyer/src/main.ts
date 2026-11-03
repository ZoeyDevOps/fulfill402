import { isSafeError, M1_CAPABILITY_NOTICE, MILESTONE, SIMULATED_PAYMENTS_LABEL } from "@fulfill402/contracts";
import { createLogger, errorFields, loadBuyerConfig, logLevelFromEnv, onShutdown, type BuyerConfig } from "@fulfill402/runtime";
import { checkApi } from "./api.ts";
import { parseCommand, USAGE } from "./cli.ts";
import {
  acquireLease,
  BuyerBusyError,
  daemonHoldsLock,
  describeLock,
  ensureStateDir,
  journalEntryCount,
  LeaseLostError,
  RENEW_MS,
  type BusyReason,
  type BuyerLease,
} from "./state.ts";

/** Exit codes: 0 ok, 1 error, 2 usage, 3 not implemented in this milestone, 4 another buyer is active. */
const EXIT = { ok: 0, error: 1, usage: 2, notImplemented: 3, busy: 4 } as const;

const BUSY: Record<BusyReason, string> = {
  held: "Another buyer (the daemon or another CLI run) holds the buyer lock. Stop the daemon (pnpm lab:up --headless) before using the buyer CLI; two buyers must never run at once.",
  settling:
    "The buyer lock is changing hands or recovering from an interrupted buyer. Try again in about 15 seconds; two buyers must never run at once.",
  unrecognized:
    "The buyer lock (buyer.lock in the buyer state) has unexpected contents and is never taken over automatically. With no buyer running, inspect and remove it by hand; two buyers must never run at once.",
};

function print(lines: string[]): void {
  process.stdout.write(`${lines.join("\n")}\n`);
}

async function status(config: BuyerConfig): Promise<number> {
  const api = await checkApi(config.apiBaseUrl);
  print([
    `Fulfill402 buyer (${MILESTONE})`,
    `Payment mode: ${config.paymentMode} (${SIMULATED_PAYMENTS_LABEL})`,
    "Purchases: not implemented in M1",
    `Buyer daemon: ${daemonHoldsLock(config.stateDir) ? "running" : "not running"}`,
    `Buyer lock: ${describeLock(config.stateDir)}`,
    `Journal entries: ${journalEntryCount(config.stateDir)}`,
    `API: ${api.reachable ? api.status : "unreachable"}`,
  ]);
  return EXIT.ok;
}

/** The CLI holds the lock while it acts, so a daemon cannot start beside it (and vice versa). */
function purchase(config: BuyerConfig): number {
  ensureStateDir(config.stateDir);
  let lease: BuyerLease;
  try {
    lease = acquireLease(config.stateDir, "cli");
  } catch (error) {
    if (!(error instanceof BuyerBusyError)) throw error;
    print([BUSY[error.reason]]);
    return EXIT.busy;
  }
  try {
    lease.assertHeld();
    print([
      "Purchasing is not implemented in M1.",
      "No order, payment authorization, settlement or job was created, and no journal entry was written.",
      `Payment mode: ${config.paymentMode} (${SIMULATED_PAYMENTS_LABEL}).`,
    ]);
    return EXIT.notImplemented;
  } catch (error) {
    if (!(error instanceof LeaseLostError)) throw error;
    print([BUSY.settling]);
    return EXIT.busy;
  } finally {
    lease.release();
  }
}

function healthcheck(config: BuyerConfig): number {
  const healthy = daemonHoldsLock(config.stateDir);
  print([healthy ? "buyer daemon healthy" : "buyer daemon not healthy"]);
  return healthy ? EXIT.ok : EXIT.error;
}

/** M1 daemon: holds the lock, renews it, and reports API health changes. It never purchases. */
async function daemon(config: BuyerConfig): Promise<number> {
  const logger = createLogger("buyer", config.logLevel);
  ensureStateDir(config.stateDir);
  let lease: BuyerLease;
  try {
    lease = acquireLease(config.stateDir, "daemon");
  } catch (error) {
    if (error instanceof BuyerBusyError) {
      logger.error({ event: "buyer_busy", reason: error.reason }, "another buyer process holds the lock, or it is settling");
      return EXIT.busy;
    }
    throw error;
  }
  let lastApi = "";
  const observeApi = async () => {
    const api = await checkApi(config.apiBaseUrl);
    const state = api.reachable ? api.status : "unreachable";
    if (state !== lastApi) logger.info({ event: "api_observed", api: state }, "API state");
    lastApi = state;
  };
  const timer = setInterval(() => {
    try {
      lease.renew();
    } catch (error) {
      // Fenced (renewal came too late), taken over, or the lock could not be read or touched: stop at
      // once. Release removes only this daemon's own owner file, if it is still there.
      const lost = error instanceof LeaseLostError;
      const code = lost ? error.code : (error as NodeJS.ErrnoException).code;
      logger.error({ event: "lease_lost", ...(code ? { code } : {}) }, "the buyer lock was lost; stopping");
      lease.release();
      process.exit(lost ? EXIT.busy : EXIT.error);
    }
    void observeApi();
  }, RENEW_MS);
  onShutdown(logger, async () => {
    clearInterval(timer);
    lease.release();
  });
  await observeApi();
  logger.info(
    { event: "buyer_daemon_idle", paymentMode: config.paymentMode, journalEntries: journalEntryCount(config.stateDir), purchases: "not_implemented" },
    `buyer daemon idle. ${M1_CAPABILITY_NOTICE}`,
  );
  return new Promise<number>(() => undefined);
}

async function main(): Promise<number> {
  const parsed = parseCommand(process.argv.slice(2));
  if ("error" in parsed) {
    process.stderr.write(`buyer: ${parsed.error}\n\n${USAGE}`);
    return EXIT.usage;
  }
  if (parsed.command === "help") {
    process.stdout.write(USAGE);
    return EXIT.ok;
  }
  const config = loadBuyerConfig();
  switch (parsed.command) {
    case "status":
      return status(config);
    case "purchase":
      return purchase(config);
    case "healthcheck":
      return healthcheck(config);
    case "daemon":
      return daemon(config);
  }
}

main().then(
  code => process.exit(code),
  error => {
    const fields = errorFields(error);
    if (isSafeError(error)) process.stderr.write(`buyer: ${error.code}: ${error.message}\n`);
    else createLogger("buyer", logLevelFromEnv()).error({ event: "buyer_failed", ...fields }, "buyer failed");
    process.exit(EXIT.error);
  },
);
