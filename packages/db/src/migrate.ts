import { SafeError } from "@fulfill402/contracts";
import { assertSupportedServer, connectClient, sqlState, type ConnectionInfo } from "./connection.ts";
import { schemaFingerprint } from "./fingerprint.ts";
import { compareHistory, loadMigrations, type AppliedMigration, type Migration } from "./migrations.ts";

/** Session advisory lock that serializes migration runners against one database. */
export const MIGRATION_LOCK_KEY = 4_024_020_001n;

export const HISTORY_TABLE = "migrations.history";

/** How long a runner waits for another to finish. */
const LOCK_WAIT_MS = 120_000;

const HISTORY_DDL = `
  CREATE SCHEMA IF NOT EXISTS migrations;
  CREATE TABLE IF NOT EXISTS migrations.history (
    version integer PRIMARY KEY CHECK (version > 0),
    name text NOT NULL CHECK (name ~ '^[a-z0-9_]{1,60}$'),
    checksum text NOT NULL CHECK (checksum ~ '^[0-9a-f]{64}$'),
    schema_fingerprint text NOT NULL CHECK (schema_fingerprint ~ '^[0-9a-f]{64}$'),
    applied_at timestamptz NOT NULL DEFAULT now(),
    applied_by text NOT NULL DEFAULT current_user
  );
`;

/** Refuses a schema whose definitions differ from what the last applied migration recorded. */
export async function assertNoDrift(db: Parameters<typeof schemaFingerprint>[0], recorded: string | undefined): Promise<void> {
  if (recorded === undefined) return;
  if ((await schemaFingerprint(db)) !== recorded) {
    throw new SafeError("schema_drift", "the app schema differs from what its migrations created (changed outside migrations)");
  }
}

export interface MigrationRunHooks {
  /** Test seam: runs while this runner holds the migration lock, before reading history. */
  onLockAcquired?: () => Promise<void>;
}

export interface MigrationRunResult {
  applied: number[];
  alreadyApplied: number;
}

/**
 * Applies pending migrations as the migration role. Holds a session advisory lock for the whole
 * run, so concurrent runners serialize and later ones find nothing to do. Each migration and its
 * history row commit in one transaction. Applied files whose checksum changed are refused.
 */
export async function runMigrations(
  migrator: ConnectionInfo,
  options: { migrations?: Migration[]; hooks?: MigrationRunHooks } = {},
): Promise<MigrationRunResult> {
  const migrations = options.migrations ?? loadMigrations();
  const client = await connectClient(migrator, "fulfill402-migrate");
  try {
    await assertSupportedServer(client);
    // Wait (bounded) for a concurrent runner, then restore the session's DDL lock timeout.
    await client.query(`SET lock_timeout = ${LOCK_WAIT_MS}`);
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_KEY.toString()]);
    await client.query("RESET lock_timeout");
    try {
      await options.hooks?.onLockAcquired?.();
      await client.query(HISTORY_DDL);
      const { rows } = await client.query<AppliedMigration & { schema_fingerprint: string }>(
        `SELECT version, name, checksum, schema_fingerprint FROM ${HISTORY_TABLE} ORDER BY version`,
      );
      const { pending } = compareHistory(rows, migrations);
      // Never build on a schema that was changed outside migrations.
      await assertNoDrift(client, rows.at(-1)?.schema_fingerprint);
      for (const migration of pending) {
        await client.query("BEGIN");
        try {
          await client.query(migration.sql);
          await client.query(`INSERT INTO ${HISTORY_TABLE} (version, name, checksum, schema_fingerprint) VALUES ($1, $2, $3, $4)`, [
            migration.version,
            migration.name,
            migration.checksum,
            await schemaFingerprint(client),
          ]);
          await client.query("COMMIT");
        } catch (error) {
          await client.query("ROLLBACK").catch(() => undefined);
          if (error instanceof SafeError) throw error;
          throw new SafeError(
            "migration_files_invalid",
            `migration ${migration.version} failed to apply (SQLSTATE ${sqlState(error) ?? "unknown"}) and was rolled back`,
          );
        }
      }
      return { applied: pending.map(migration => migration.version), alreadyApplied: rows.length };
    } finally {
      await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY.toString()]).catch(() => undefined);
    }
  } finally {
    await client.end().catch(() => undefined);
  }
}
