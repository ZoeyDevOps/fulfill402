import { createLogger, errorFields, loadMigrateConfig, logLevelFromEnv } from "@fulfill402/runtime";
import { checkSchemaCompatibility, retryWhileUnreachable } from "../compat.ts";
import { createPool } from "../connection.ts";
import { setupDatabase } from "../setup.ts";

/**
 * The schema step: provision roles, apply migrations, install the queue schema and grant runtime
 * access, then confirm the result from the runtime role's side. Exits 0 only when all succeed.
 */
const logger = createLogger("migrate", logLevelFromEnv());

async function main(): Promise<void> {
  const config = loadMigrateConfig();
  // The server may still be finishing its first start; wait for it, but never retry a refused login.
  const result = await retryWhileUnreachable(() => setupDatabase({ admin: config.admin, migrator: config.migrator, runtime: config.runtime }), {
    onWaiting: () => logger.warn({ event: "waiting_for_database" }, "database not reachable yet"),
  });
  logger.info(
    {
      event: "schema_step_applied",
      serverVersion: result.serverVersion,
      createdRoles: result.createdRoles.length,
      appliedMigrations: result.applied,
      alreadyApplied: result.alreadyApplied,
    },
    result.applied.length > 0 ? "migrations applied" : "schema already current",
  );
  const pool = createPool(config.runtime, { applicationName: "fulfill402-migrate-verify", max: 1 });
  try {
    const status = await checkSchemaCompatibility(pool, config.runtime);
    logger.info({ event: "schema_verified", schemaVersion: status.schemaVersion, queue: status.queue }, "runtime role verified");
  } finally {
    await pool.end();
  }
}

main().catch(error => {
  logger.fatal({ event: "schema_step_failed", ...errorFields(error) }, "schema step failed");
  process.exitCode = 1;
});
