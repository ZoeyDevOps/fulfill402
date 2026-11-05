import type pg from "pg";
import { QUEUE, SafeError } from "@fulfill402/contracts";

type Privilege = "SELECT" | "INSERT" | "UPDATE" | "DELETE";

/**
 * What the runtime role may do with each domain table. Append-only and immutable tables get no
 * UPDATE or DELETE; their row and TRUNCATE triggers enforce the same for every role, including the
 * owner. A table missing from this map fails migration, so a new table cannot ship without a policy.
 */
export const RUNTIME_TABLE_PRIVILEGES: Readonly<Record<string, readonly Privilege[]>> = {
  demo_runs: ["SELECT", "INSERT", "UPDATE"],
  orders: ["SELECT", "INSERT", "UPDATE"],
  payment_intents: ["SELECT", "INSERT"],
  payments: ["SELECT", "INSERT", "UPDATE"],
  payment_reconciliation: ["SELECT", "INSERT", "UPDATE"],
  simulated_settlements: ["SELECT", "INSERT"],
  admission_outbox: ["SELECT", "INSERT", "UPDATE"],
  job_attempts: ["SELECT", "INSERT", "UPDATE"],
  results: ["SELECT", "INSERT"],
  events: ["SELECT", "INSERT"],
  lab_commands: ["SELECT", "INSERT", "UPDATE"],
  lab_checkpoints: ["SELECT", "INSERT", "UPDATE"],
  local_sessions: ["SELECT", "INSERT", "UPDATE", "DELETE"],
};

/** Privileges the runtime role must never hold on a domain table. */
const NEVER_GRANTED = ["TRUNCATE", "REFERENCES", "TRIGGER"] as const;
const ALL_PRIVILEGES: readonly Privilege[] = ["SELECT", "INSERT", "UPDATE", "DELETE"];

async function domainTables(db: pg.ClientBase): Promise<string[]> {
  const { rows } = await db.query<{ name: string }>("SELECT tablename AS name FROM pg_tables WHERE schemaname = 'app' ORDER BY 1");
  return rows.map(row => row.name);
}

/**
 * Grants the runtime role exactly the policy above, read access to migration history, and data
 * access to the queue library's schema (whose tables pg-boss owns and the domain never reads).
 * Runs as the migration role after migrations and queue setup; repeatable.
 */
export async function applyRuntimeAccess(migrator: pg.ClientBase, runtimeUser: string): Promise<void> {
  const role = migrator.escapeIdentifier(runtimeUser);
  const queueSchema = migrator.escapeIdentifier(QUEUE.schema);
  const tables = await domainTables(migrator);
  const unknown = tables.filter(table => !(table in RUNTIME_TABLE_PRIVILEGES));
  if (unknown.length > 0) throw new SafeError("migration_files_invalid", `tables without a runtime access policy: ${unknown.join(", ")}`);
  const missing = Object.keys(RUNTIME_TABLE_PRIVILEGES).filter(table => !tables.includes(table));
  if (missing.length > 0) throw new SafeError("schema_not_migrated", `expected tables are missing: ${missing.join(", ")}`);

  await migrator.query("BEGIN");
  try {
    await migrator.query(`REVOKE ALL ON SCHEMA app, migrations FROM PUBLIC`);
    await migrator.query(`GRANT USAGE ON SCHEMA app, migrations TO ${role}`);
    for (const table of tables) {
      const name = `app.${migrator.escapeIdentifier(table)}`;
      await migrator.query(`REVOKE ALL ON TABLE ${name} FROM PUBLIC, ${role}`);
      await migrator.query(`GRANT ${RUNTIME_TABLE_PRIVILEGES[table]!.join(", ")} ON TABLE ${name} TO ${role}`);
    }
    await migrator.query(`REVOKE ALL ON TABLE migrations.history FROM PUBLIC, ${role}`);
    await migrator.query(`GRANT SELECT ON TABLE migrations.history TO ${role}`);
    await migrator.query(`GRANT USAGE ON SCHEMA ${queueSchema} TO ${role}`);
    await migrator.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${queueSchema} TO ${role}`);
    await migrator.query(`GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA ${queueSchema} TO ${role}`);
    await migrator.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA ${queueSchema} GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${role}`);
    await migrator.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA ${queueSchema} GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO ${role}`);
    await migrator.query("COMMIT");
  } catch (error) {
    await migrator.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

/**
 * Run by API and worker at startup, as their own role: refuses a superuser, a role that can change
 * the schema or belongs to another role, and a role whose table privileges differ from the policy.
 */
export async function verifyRuntimeAccess(runtime: pg.ClientBase | pg.Pool): Promise<void> {
  const { rows: roleRows } = await runtime.query<{ superuser: boolean; createsInApp: boolean; ownsApp: boolean; memberships: number }>(
    `SELECT r.rolsuper AS superuser,
            has_schema_privilege(current_user, 'app', 'CREATE') AS "createsInApp",
            n.nspowner = r.oid AS "ownsApp",
            (SELECT count(*)::int FROM pg_auth_members m WHERE m.member = r.oid) AS memberships
       FROM pg_roles r, pg_namespace n
      WHERE r.rolname = current_user AND n.nspname = 'app'`,
  );
  const role = roleRows[0];
  if (!role) throw new SafeError("schema_not_migrated", "the app schema does not exist");
  // A member of another role could SET ROLE to it (for example to the migration role).
  if (role.superuser || role.createsInApp || role.ownsApp || role.memberships > 0) {
    throw new SafeError("runtime_role_too_privileged", "services must connect with the runtime role, not the migration or administrative role");
  }
  for (const [table, granted] of Object.entries(RUNTIME_TABLE_PRIVILEGES)) {
    for (const privilege of ALL_PRIVILEGES) {
      const { rows } = await runtime.query<{ allowed: boolean }>("SELECT has_table_privilege(current_user, $1, $2) AS allowed", [
        `app.${table}`,
        privilege,
      ]);
      if (rows[0]!.allowed !== granted.includes(privilege)) {
        throw new SafeError("runtime_access_missing", `runtime privileges on app.${table} differ from the access policy`);
      }
    }
    for (const privilege of NEVER_GRANTED) {
      const { rows } = await runtime.query<{ allowed: boolean }>("SELECT has_table_privilege(current_user, $1, $2) AS allowed", [
        `app.${table}`,
        privilege,
      ]);
      if (rows[0]!.allowed) throw new SafeError("runtime_role_too_privileged", `the runtime role holds ${privilege} on app.${table}`);
    }
  }
}
