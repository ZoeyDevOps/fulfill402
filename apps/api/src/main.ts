import { once } from "node:events";
import type { Server } from "node:http";
import { createPool, waitForSchemaCompatibility } from "@fulfill402/db";
import {
  createLogger,
  DEFAULT_WEB_DIST_DIR,
  loadApiConfig,
  loadDatasetFixture,
  logLevelFromEnv,
  onShutdown,
  runService,
} from "@fulfill402/runtime";
import { assertUiAssets, createApp } from "./app.ts";
import { createHealthProbe } from "./health.ts";

const logger = createLogger("api", logLevelFromEnv());

function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
}

await runService(logger, async () => {
  const config = loadApiConfig();
  const webDistDir = config.webDistDir ?? DEFAULT_WEB_DIST_DIR;
  assertUiAssets(webDistDir);
  loadDatasetFixture(config.fixtureDir);

  const pool = createPool(config.db, { applicationName: "fulfill402-api", max: 5 });
  const schema = await waitForSchemaCompatibility(pool, config.db, {
    onWaiting: () => logger.warn({ event: "waiting_for_database" }, "database not reachable yet"),
  });

  const app = createApp({ health: createHealthProbe(pool, schema, config.paymentMode), webDistDir, logger });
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
      purchases: "not_implemented",
    },
    "API ready: simulated payments; purchases are not implemented in M1",
  );
});
