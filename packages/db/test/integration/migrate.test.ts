import { cpSync, mkdtempSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { PgBoss } from "pg-boss";
import { afterAll, describe, expect, it } from "vitest";
import { QUEUE, SafeError } from "@fulfill402/contracts";
import { createEvidenceLog } from "@fulfill402/contracts/evidence";
import {
  checkSchemaCompatibility,
  connectClient,
  createPool,
  installQueue,
  loadMigrations,
  MIGRATIONS_DIR,
  provisionDatabase,
  runMigrations,
  setupDatabase,
  type ConnectionInfo,
} from "../../src/index.ts";
import { createGate, createTestDatabase, dropAll, waitFor, type TestDatabase } from "../../src/testing.ts";

const evidence = createEvidenceLog("migrations");
const databases: TestDatabase[] = [];
const scratch: string[] = [];

afterAll(async () => {
  evidence.flush();
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
  await dropAll(databases);
});

async function freshDatabase(provision = true): Promise<TestDatabase> {
  const db = await createTestDatabase();
  databases.push(db);
  if (provision) {
    const admin = await connectClient(db.admin, "test-provision");
    try {
      await provisionDatabase(admin, { database: db.database, migrator: db.migrator, runtime: db.runtime });
    } finally {
      await admin.end();
    }
  }
  return db;
}

function migrationsCopy(): string {
  const dir = mkdtempSync(join(tmpdir(), "f402-migrations-"));
  scratch.push(dir);
  cpSync(MIGRATIONS_DIR, dir, { recursive: true });
  return dir;
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof SafeError) return error.code;
    throw error;
  }
  throw new Error("expected a SafeError");
}

async function history(info: ConnectionInfo) {
  const client = await connectClient(info, "test-history");
  try {
    const { rows } = await client.query<{ version: number; checksum: string; applied_at: Date }>(
      "SELECT version, checksum, applied_at FROM migrations.history ORDER BY version",
    );
    return rows;
  } finally {
    await client.end();
  }
}

async function compat(db: TestDatabase, migrations = loadMigrations(), as: ConnectionInfo = db.runtime) {
  const pool = createPool(as, { applicationName: "test-compat", max: 2 });
  try {
    return await checkSchemaCompatibility(pool, as, migrations);
  } finally {
    await pool.end();
  }
}

describe("schema setup against PostgreSQL 17", () => {
  it("migrates a fresh database, then repeats as a no-op", async () => {
    const db = await freshDatabase(false);
    const first = await setupDatabase({ admin: db.admin, migrator: db.migrator, runtime: db.runtime });
    expect(first.serverVersion).toMatch(/^17\./);
    expect(first.applied).toEqual([1, 2, 3]);
    expect(first.alreadyApplied).toBe(0);
    expect(first.createdRoles).toEqual([db.migrator.user, db.runtime.user]);
    const before = await history(db.migrator);
    expect(before.map(row => [row.version, row.checksum])).toEqual(loadMigrations().map(m => [m.version, m.checksum]));

    const second = await setupDatabase({ admin: db.admin, migrator: db.migrator, runtime: db.runtime });
    expect(second.applied).toEqual([]);
    expect(second.alreadyApplied).toBe(3);
    expect(second.createdRoles).toEqual([]);
    expect(await history(db.migrator)).toEqual(before);

    const status = await compat(db);
    expect(status).toMatchObject({ schemaVersion: 3, queue: "compatible" });
    evidence.record("fresh_and_repeat", {
      serverMajor: Number(first.serverVersion.split(".")[0]),
      firstApplied: first.applied,
      repeatApplied: second.applied,
      historyUnchanged: true,
      runtimeCompatible: true,
    });
  });

  it("serializes concurrent migrators on the advisory lock", async () => {
    const db = await freshDatabase();
    const holding = createGate();
    const release = createGate();
    const first = runMigrations(db.migrator, {
      hooks: {
        onLockAcquired: async () => {
          holding.open();
          await release.opened;
        },
      },
    });
    await holding.opened;
    const second = runMigrations(db.migrator);
    // Observed as the same role: other roles' wait details are hidden from a non-superuser.
    const observer = await connectClient(db.migrator, "test-observer");
    try {
      // The second runner is observably blocked on the advisory lock, not merely slower.
      await waitFor(async () => {
        const { rows } = await observer.query<{ waiting: number }>(
          `SELECT count(*)::int AS waiting FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock' AND wait_event = 'advisory'`,
        );
        return rows[0]!.waiting === 1;
      }, "second migrator to wait on the advisory lock");
    } finally {
      await observer.end();
    }
    release.open();
    const [a, b] = await Promise.all([first, second]);
    expect(a.applied).toEqual([1, 2, 3]);
    expect(b.applied).toEqual([]);
    expect(b.alreadyApplied).toBe(3);
    expect((await history(db.migrator)).map(row => row.version)).toEqual([1, 2, 3]);
    evidence.record("concurrent_migrators", { secondObservedWaiting: true, firstApplied: a.applied, secondApplied: b.applied, historyRows: 1 });
  });

  it("refuses an altered applied migration, a missing one, and a database ahead of the code", async () => {
    const db = await freshDatabase(false);
    await setupDatabase({ admin: db.admin, migrator: db.migrator, runtime: db.runtime });

    const altered = migrationsCopy();
    appendFileSync(join(altered, "0001_foundation.sql"), "\n-- edited after it was applied\n");
    expect(await codeOf(runMigrations(db.migrator, { migrations: loadMigrations(altered) }))).toBe("schema_checksum_mismatch");
    expect(await codeOf(compat(db, loadMigrations(altered)))).toBe("schema_checksum_mismatch");

    const ahead = migrationsCopy();
    writeFileSync(join(ahead, "0004_later.sql"), "CREATE TABLE app.later_feature (id integer PRIMARY KEY);\n");
    expect(await codeOf(compat(db, loadMigrations(ahead)))).toBe("schema_not_migrated");
    // Upgrade path: the pending migration applies, and then a build without it is behind the database.
    expect((await runMigrations(db.migrator, { migrations: loadMigrations(ahead) })).applied).toEqual([4]);
    expect(await codeOf(compat(db))).toBe("schema_ahead_of_code");
    evidence.record("incompatible_schema", {
      alteredMigration: "schema_checksum_mismatch",
      pendingMigration: "schema_not_migrated",
      databaseAheadOfCode: "schema_ahead_of_code",
      upgradeApplied: [4],
    });
  });

  it("rolls back a failing migration with its history row", async () => {
    const db = await freshDatabase();
    const broken = migrationsCopy();
    writeFileSync(join(broken, "0004_broken.sql"), "CREATE TABLE app.half_done (id integer);\nSELECT * FROM app.does_not_exist;\n");
    expect(await codeOf(runMigrations(db.migrator, { migrations: loadMigrations(broken) }))).toBe("migration_files_invalid");
    expect((await history(db.migrator)).map(row => row.version)).toEqual([1, 2, 3]);
    const client = await connectClient(db.migrator, "test-check");
    try {
      const { rows } = await client.query<{ exists: boolean }>("SELECT to_regclass('app.half_done') IS NOT NULL AS exists");
      expect(rows[0]!.exists).toBe(false);
    } finally {
      await client.end();
    }
  });

  it("rejects malformed migration sets before touching the database", () => {
    const gap = migrationsCopy();
    writeFileSync(join(gap, "0005_gap.sql"), "SELECT 1;\n");
    expect(() => loadMigrations(gap)).toThrow(SafeError);
    const badName = migrationsCopy();
    writeFileSync(join(badName, "2_Bad.sql"), "SELECT 1;\n");
    expect(() => loadMigrations(badName)).toThrow(SafeError);
  });

  it("checks schema, runtime role and queue at service startup", async () => {
    const db = await freshDatabase();
    expect(await codeOf(compat(db))).toBe("schema_not_migrated");
    await setupDatabase({ admin: db.admin, migrator: db.migrator, runtime: db.runtime });
    // A service configured with the migration role is refused.
    expect(await codeOf(compat(db, loadMigrations(), db.migrator))).toBe("runtime_role_too_privileged");

    // Queue settings drift is detected through pg-boss's public API, then reconciled by setup.
    const boss = new PgBoss({ ...db.migrator, schema: QUEUE.schema, migrate: false, supervise: false, schedule: false, registerInstance: false });
    boss.on("error", () => undefined);
    await boss.start();
    await boss.updateQueue(QUEUE.name, { retryLimit: 5 });
    await boss.stop({ graceful: false, close: true });
    expect(await codeOf(compat(db))).toBe("queue_schema_incompatible");
    await installQueue(db.migrator);
    expect((await compat(db)).queue).toBe("compatible");

    // A schema changed by hand after migration is detected by the recorded fingerprint, both at
    // service startup and by the migration runner, even though the history still matches.
    const migrator = new pg.Client(db.migrator);
    await migrator.connect();
    await migrator.query("ALTER TABLE app.events DISABLE TRIGGER events_append_only");
    expect(await codeOf(compat(db))).toBe("schema_drift");
    expect(await codeOf(runMigrations(db.migrator))).toBe("schema_drift");
    await migrator.query("ALTER TABLE app.events ENABLE TRIGGER events_append_only");
    await migrator.query("ALTER TABLE app.results DROP CONSTRAINT results_hash_matches_bytes");
    expect(await codeOf(compat(db))).toBe("schema_drift");
    await migrator.query(
      "ALTER TABLE app.results ADD CONSTRAINT results_hash_matches_bytes CHECK (sha256 = encode(sha256(convert_to(canonical_json_text, 'UTF8')), 'hex'))",
    );
    expect((await compat(db)).schemaVersion).toBe(3);

    // Privileges beyond the policy, and membership in another role, are refused; a missing grant too.
    await migrator.query(`GRANT TRUNCATE ON app.events TO ${db.runtime.user}`);
    expect(await codeOf(compat(db))).toBe("runtime_role_too_privileged");
    await migrator.query(`REVOKE TRUNCATE ON app.events FROM ${db.runtime.user}`);
    const admin = new pg.Client(db.admin);
    await admin.connect();
    await admin.query(`GRANT ${db.migrator.user} TO ${db.runtime.user}`);
    expect(await codeOf(compat(db))).toBe("runtime_role_too_privileged");
    await admin.query(`REVOKE ${db.migrator.user} FROM ${db.runtime.user}`);
    await admin.end();
    await migrator.query(`REVOKE INSERT ON app.events FROM ${db.runtime.user}`);
    await migrator.end();
    expect(await codeOf(compat(db))).toBe("runtime_access_missing");
    evidence.record("startup_checks", {
      unmigrated: "schema_not_migrated",
      migrationRoleAsService: "runtime_role_too_privileged",
      queueDrift: "queue_schema_incompatible",
      disabledTrigger: "schema_drift",
      droppedCheck: "schema_drift",
      runnerOnDriftedSchema: "schema_drift",
      extraPrivilege: "runtime_role_too_privileged",
      roleMembership: "runtime_role_too_privileged",
      missingGrant: "runtime_access_missing",
    });
  });
});
