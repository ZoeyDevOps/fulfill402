import { CAPABILITY_NOTICE, isSafeError, MILESTONE, SafeError, SIMULATED_PAYMENTS_LABEL } from "@fulfill402/contracts";
import { createLogger, errorFields, loadBuyerConfig, logLevelFromEnv, onShutdown, readSecretFile, type BuyerConfig } from "@fulfill402/runtime";
import { purchase as submitPurchase } from "./purchase-client.ts";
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
const EXIT = { ok: 0, error: 1, usage: 2, busy: 4 } as const;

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
    "Purchases: simulated admission; report execution is not implemented",
    `Buyer daemon: ${daemonHoldsLock(config.stateDir) ? "running" : "not running"}`,
    `Buyer lock: ${describeLock(config.stateDir)}`,
    `Journal entries: ${journalEntryCount(config.stateDir)}`,
    `API: ${api.reachable ? api.status : "unreachable"}`,
  ]);
  return EXIT.ok;
}

/** The CLI holds the lock while it acts, so a daemon cannot start beside it (and vice versa). */
async function purchase(config: BuyerConfig, runId: string | undefined, duplicate = false): Promise<number> {
  if (!runId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(runId)) {
    print(["buyer purchase requires --run with the active simulated run; create or show it with pnpm lab:run"]);
    return EXIT.usage;
  }
  const tokenFile = process.env["BUYER_API_TOKEN_FILE"];
  if (!tokenFile) throw new SafeError("invalid_config", "BUYER_API_TOKEN_FILE is required");
  try {
    const result = await submitPurchase({ stateDir: config.stateDir, apiBaseUrl: config.apiBaseUrl,
      publicOrigin: process.env["BUYER_PUBLIC_ORIGIN"] ?? config.apiBaseUrl,
      token: readSecretFile(tokenFile, "BUYER_API_TOKEN_FILE"), runId, duplicate });
    print([SIMULATED_PAYMENTS_LABEL, JSON.stringify(result), CAPABILITY_NOTICE]);
    return EXIT.ok;
  } catch (error) {
    if (error instanceof BuyerBusyError || error instanceof LeaseLostError) { print([BUSY.held]); return EXIT.busy; }
    throw error;
  }
}

function healthcheck(config: BuyerConfig): number {
  const healthy = daemonHoldsLock(config.stateDir);
  print([healthy ? "buyer daemon healthy" : "buyer daemon not healthy"]);
  return healthy ? EXIT.ok : EXIT.error;
}

/** Idle daemon: holds the lock, renews it, and reports API health changes. It never purchases. */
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
    { event: "buyer_daemon_idle", paymentMode: config.paymentMode, journalEntries: journalEntryCount(config.stateDir), purchases: "manual_simulated_admission" },
    `buyer daemon idle. ${CAPABILITY_NOTICE}`,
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
      return purchase(config, parsed.runId ?? process.env["BUYER_RUN_ID"], parsed.labDuplicate === true);
    case "healthcheck":
      return healthcheck(config);
    case "daemon":
      return daemon(config);
  }
}

// A completed command lets the event loop drain instead of calling process.exit(): on Windows an
// exit racing fetch's closing connection handles aborts Node inside libuv (async.c, status
// 0xC0000409) after the purchase already succeeded. Every timer the buyer starts is cleared or unref'd.
main().then(
  code => { process.exitCode = code; },
  error => {
    const fields = errorFields(error);
    if (isSafeError(error)) process.stderr.write(`buyer: ${error.code}: ${error.message}\n`);
    else createLogger("buyer", logLevelFromEnv()).error({ event: "buyer_failed", ...fields }, "buyer failed");
    process.exit(EXIT.error);
  },
);
