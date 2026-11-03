import { once } from "node:events";
import type { Server } from "node:http";
import { SafeError } from "@fulfill402/contracts";
import { createPool, waitForSchemaCompatibility } from "@fulfill402/db";
import { createSimulatedAdapter } from "@fulfill402/payments";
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
import { createHealthProbe } from "./health.ts";
import { createAuth } from "./auth.ts";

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
  const webDistDir = config.webDistDir ?? DEFAULT_WEB_DIST_DIR;
  assertUiAssets(webDistDir);
  loadDatasetFixture(config.fixtureDir);

  const pool = createPool(config.db, { applicationName: "fulfill402-api", max: 5 });
  const schema = await waitForSchemaCompatibility(pool, config.db, {
    onWaiting: () => logger.warn({ event: "waiting_for_database" }, "database not reachable yet"),
  });

  const auth = await createAuth(pool, { publicOrigin, buyerToken, operatorBootstrapCode, internalHost: process.env["API_INTERNAL_HOST"] ?? "api:3000" });
  const app = createApp({ health: createHealthProbe(pool, schema, config.paymentMode), webDistDir, logger,
    purchase: { pool, publicOrigin, auth, adapter: createSimulatedAdapter(pool) } });
  const server = app.listen(config.port, config.host);
  await once(server, "listening");
  onShutdown(logger, async () => {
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
    },
    "API ready: simulated paid admission; report execution remains unavailable",
  );
});
