import type pg from "pg";
import { SafeError } from "@fulfill402/contracts";
import { verifyRuntimeAccess } from "./access.ts";
import { assertSupportedServer, type ConnectionInfo } from "./connection.ts";
import { compareHistory, loadMigrations, type AppliedMigration, type Migration } from "./migrations.ts";
import { assertNoDrift, HISTORY_TABLE } from "./migrate.ts";
import { checkQueue } from "./queue.ts";

export interface SchemaStatus {
  serverVersion: string;
  schemaVersion: number;
  queue: "compatible";
}

/**
 * What API and worker run before serving: PostgreSQL 17, a migration history identical to the
 * bundled files with nothing pending, schema definitions unchanged since migration, a correctly
 * scoped runtime role, and a compatible queue schema. Any difference stops the service with a safe
 * error code.
 */
export async function checkSchemaCompatibility(
  pool: pg.Pool,
  runtime: ConnectionInfo,
  migrations: readonly Migration[] = loadMigrations(),
): Promise<SchemaStatus> {
  const { version } = await assertSupportedServer(pool);
  const { rows: tables } = await pool.query<{ exists: boolean }>("SELECT to_regclass($1) IS NOT NULL AS exists", [HISTORY_TABLE]);
  if (!tables[0]!.exists) throw new SafeError("schema_not_migrated", "the database has no migration history; run the migration step first");
  const { rows } = await pool.query<AppliedMigration & { schema_fingerprint: string }>(
    `SELECT version, name, checksum, schema_fingerprint FROM ${HISTORY_TABLE} ORDER BY version`,
  );
  const { pending } = compareHistory(rows, migrations);
  if (pending.length > 0) throw new SafeError("schema_not_migrated", `${pending.length} migration(s) have not been applied`);
  await assertNoDrift(pool, rows.at(-1)?.schema_fingerprint);
  await verifyRuntimeAccess(pool);
  await checkQueue(runtime);
  return { serverVersion: version, schemaVersion: rows.length, queue: "compatible" };
}

const CONNECTION_ERROR_CODES = new Set(["ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "EAI_AGAIN", "ETIMEDOUT", "EHOSTUNREACH", "57P03"]);

/** True for errors that mean "not reachable yet", never for a refused login or a schema problem. */
export function isConnectionError(error: unknown): boolean {
  if (error instanceof SafeError) return error.code === "database_unreachable";
  if (!(error instanceof Error)) return false;
  const code = (error as { code?: unknown }).code;
  if (typeof code === "string" && (CONNECTION_ERROR_CODES.has(code) || code.startsWith("08"))) return true;
  return /timeout expired|Connection terminated/i.test(error.message);
}

export interface RetryOptions {
  timeoutMs?: number;
  intervalMs?: number;
  onWaiting?: () => void;
}

/**
 * Retries `work` only while the database is unreachable (for example while Compose starts it);
 * any other failure, including a refused login, is thrown at once.
 */
export async function retryWhileUnreachable<T>(work: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const deadline = Date.now() + (options.timeoutMs ?? 60_000);
  for (;;) {
    try {
      return await work();
    } catch (error) {
      if (!isConnectionError(error)) throw error;
      if (Date.now() > deadline) throw new SafeError("database_unreachable", "the database did not become reachable in time");
      options.onWaiting?.();
      await new Promise(resolve => setTimeout(resolve, options.intervalMs ?? 1000));
    }
  }
}

/** Startup wait for API and worker: fails at once on any schema, role or queue incompatibility. */
export function waitForSchemaCompatibility(pool: pg.Pool, runtime: ConnectionInfo, options: RetryOptions = {}): Promise<SchemaStatus> {
  return retryWhileUnreachable(() => checkSchemaCompatibility(pool, runtime), options);
}
