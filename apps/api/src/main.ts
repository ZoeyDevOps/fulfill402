import { once } from "node:events";
import type { Server } from "node:http";
import { parseLabControls, SafeError } from "@fulfill402/contracts";
import { createPool, waitForSchemaCompatibility } from "@fulfill402/db";
import { createRpcChainReader, createSimulatedAdapter, parseRpcEndpoint } from "@fulfill402/payments";
import {
  createLogger,
  DEFAULT_WEB_DIST_DIR,
  loadApiConfig,
  loadDatasetFixture,
  logLevelFromEnv,
  onShutdown,
  readSecretFile,
  runService,
} from "@fulfill402/runtime";
import { assertUiAssets, createApp } from "./app.ts";
import { createStreamRegistry } from "./dashboard.ts";
import { createHealthProbe } from "./health.ts";
import { createAuth } from "./auth.ts";
import { PurchaseService } from "./purchase.ts";
import { Reconciler } from "./reconciler.ts";

const logger = createLogger("api", logLevelFromEnv());

function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
}

await runService(logger, async () => {
  const config = loadApiConfig();
  const required = (name: string): string => {
    const value = process.env[name];
    if (!value) throw new SafeError("invalid_config", `the ${name} configuration is required`);
    return value;
  };
  const publicOrigin = required("API_PUBLIC_ORIGIN");
  const buyerToken = readSecretFile(required("BUYER_API_TOKEN_FILE"), "BUYER_API_TOKEN_FILE");
  const operatorBootstrapCode = readSecretFile(required("OPERATOR_BOOTSTRAP_CODE_FILE"), "OPERATOR_BOOTSTRAP_CODE_FILE");
  // Read-only chain evidence for real payments (ADR-047): an optional private endpoint, read from a
  // secret file and never logged. Unset (the lab default), a real payment stays open as
  // `chain_reader_unavailable`; simulated payments never use it.
  const rpcFile = process.env["RECONCILER_RPC_URL_FILE"];
  const chain = rpcFile
    ? createRpcChainReader({ url: parseRpcEndpoint(readSecretFile(rpcFile, "RECONCILER_RPC_URL_FILE"), "RECONCILER_RPC_URL_FILE") })
    : undefined;
  // M4 scenario controls (ADR-052): off by default; when off, no control route exists.
  const lab = parseLabControls(process.env);
  const webDistDir = config.webDistDir ?? DEFAULT_WEB_DIST_DIR;
  assertUiAssets(webDistDir);
  loadDatasetFixture(config.fixtureDir);

  const pool = createPool(config.db, { applicationName: "fulfill402-api", max: 5 });
  const schema = await waitForSchemaCompatibility(pool, config.db, {
    onWaiting: () => logger.warn({ event: "waiting_for_database" }, "database not reachable yet"),
  });

  const auth = await createAuth(pool, { publicOrigin, buyerToken, operatorBootstrapCode, internalHost: process.env["API_INTERNAL_HOST"] ?? "api:3000" });
  const adapter = createSimulatedAdapter(pool);
  const streams = createStreamRegistry();
  const app = createApp({ health: createHealthProbe(pool, schema, config.paymentMode), webDistDir, logger,
    purchase: { pool, publicOrigin, auth, adapter, dashboard: { streams }, ...(lab.enabled ? { lab: { pool, auth, settings: lab, logger } } : {}) } });
  // Startup and periodic settlement reconciliation (ADR-047): the simulator journal for simulated
  // payments, the configured chain reader (if any) for real ones.
  const reconciler = new Reconciler({
    service: new PurchaseService({ pool, adapter, publicOrigin }),
    ...(chain ? { chain } : {}),
    onError: error => logger.warn({ event: "reconcile_failed", reason: error instanceof SafeError ? error.code : "internal" }, "settlement reconciliation pass failed"),
  });
  const server = app.listen(config.port, config.host);
  await once(server, "listening");
  reconciler.start();
  onShutdown(logger, async () => {
    await reconciler.stop();
    // Open dashboard streams never end on their own; end them so server.close() can complete.
    streams.closeAll();
    await close(server);
    await pool.end();
  });
  logger.info(
    {
      event: "api_ready",
      host: config.host,
      port: config.port,
      paymentMode: config.paymentMode,
      schemaVersion: schema.schemaVersion,
      purchases: "simulated_admission",
      chainReconciliation: chain ? "configured" : "not_configured",
      labControls: lab.enabled ? "enabled" : "disabled",
    },
    "API ready: simulated paid admission, settlement reconciliation and result reads",
  );
});
