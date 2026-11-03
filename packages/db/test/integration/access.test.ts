import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { QUEUE } from "@fulfill402/contracts";
import { createEvidenceLog } from "@fulfill402/contracts/evidence";
import { createPool, RUNTIME_TABLE_PRIVILEGES, sqlState, verifyRuntimeAccess } from "../../src/index.ts";
import { createMigratedTestDatabase, dropAll, type TestDatabase } from "../../src/testing.ts";

const evidence = createEvidenceLog("access");
let db: TestDatabase;
let runtime: pg.Pool;
let migrator: pg.Pool;

beforeAll(async () => {
  db = await createMigratedTestDatabase();
  runtime = createPool(db.runtime, { applicationName: "test-runtime", max: 2 });
  migrator = createPool(db.migrator, { applicationName: "test-migrator", max: 2 });
});

afterAll(async () => {
  evidence.flush();
  await runtime?.end();
  await migrator?.end();
  if (db) await dropAll([db]);
});

async function codeFor(pool: pg.Pool, sql: string): Promise<string> {
  return pool.query(sql).then(
    () => "accepted",
    error => sqlState(error) ?? "unknown",
  );
}

describe("runtime and migration roles", () => {
  it("are plain login roles", async () => {
    const { rows } = await migrator.query<{ rolname: string; elevated: boolean; inherits: boolean }>(
      `SELECT rolname, (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls) AS elevated, rolinherit AS inherits
         FROM pg_roles WHERE rolname = ANY($1) ORDER BY rolname`,
      [[db.migrator.user, db.runtime.user]],
    );
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row).toMatchObject({ elevated: false, inherits: false });
    await expect(verifyRuntimeAccess(runtime)).resolves.toBeUndefined();
  });

  it("keep the runtime role from changing the schema, history or append-only data", async () => {
    const attempts: Record<string, string> = {
      createTable: "CREATE TABLE app.extra (id int)",
      createSchema: "CREATE SCHEMA extra",
      createPublicTable: "CREATE TABLE public.extra (id int)",
      dropTable: "DROP TABLE app.events",
      alterTable: "ALTER TABLE app.results DROP CONSTRAINT results_hash_matches_bytes",
      disableTrigger: "ALTER TABLE app.events DISABLE TRIGGER events_append_only",
      truncateEvents: "TRUNCATE app.events",
      writeHistory: "INSERT INTO migrations.history (version, name, checksum) VALUES (99, 'x', repeat('0', 64))",
      updateResults: "UPDATE app.results SET sha256 = sha256",
      deleteEvents: "DELETE FROM app.events",
      deleteOrders: "DELETE FROM app.orders",
      becomeMigrator: `SET ROLE ${db.migrator.user}`,
      createFunction: "CREATE FUNCTION app.f() RETURNS int LANGUAGE sql AS 'SELECT 1'",
      tempTable: "CREATE TEMP TABLE scratch (id int)",
    };
    const observed: Record<string, string> = {};
    for (const [label, sql] of Object.entries(attempts)) {
      observed[label] = await codeFor(runtime, sql);
      expect(observed[label], label).toBe("42501");
    }
    // Reading history and using the queue library's tables is allowed.
    expect(await codeFor(runtime, "SELECT count(*) FROM migrations.history")).toBe("accepted");
    expect(await codeFor(runtime, `SELECT count(*) FROM ${QUEUE.schema}.queue`)).toBe("accepted");
    evidence.record("runtime_refusals", observed);
  });

  it("grant exactly the documented table policy", async () => {
    const { rows } = await runtime.query<{ table_name: string; privilege_type: string }>(
      `SELECT table_name, privilege_type FROM information_schema.role_table_grants
        WHERE grantee = current_user AND table_schema = 'app' ORDER BY 1, 2`,
    );
    const actual: Record<string, string[]> = {};
    for (const row of rows) (actual[row.table_name] ??= []).push(row.privilege_type);
    const expected = Object.fromEntries(Object.entries(RUNTIME_TABLE_PRIVILEGES).map(([table, privileges]) => [table, [...privileges].sort()]));
    expect(actual).toEqual(expected);
    evidence.record("runtime_policy", { tables: Object.keys(expected).length, matchesPolicy: true });
  });
});

describe("schema contents", () => {
  it("has every documented table and no column for raw signatures, payloads or keys", async () => {
    const { rows: tables } = await migrator.query<{ tablename: string }>("SELECT tablename FROM pg_tables WHERE schemaname = 'app' ORDER BY 1");
    expect(tables.map(row => row.tablename)).toEqual(Object.keys(RUNTIME_TABLE_PRIVILEGES).sort());
    const { rows: columns } = await migrator.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'app' AND column_name ~* '(signature|payload_raw|raw|private|secret|password|mnemonic|seed|cookie|bearer|^token$|header)'`,
    );
    expect(columns).toEqual([]);
    // events.safe_payload is the only payload column; it is constrained and allowlisted.
    const { rows: payloadColumns } = await migrator.query<{ table_name: string; column_name: string }>(
      "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'app' AND column_name LIKE '%payload%'",
    );
    expect(payloadColumns).toEqual([{ table_name: "events", column_name: "safe_payload" }]);
  });

  it("has the uniqueness, idempotency and fencing indexes and deferred invariants", async () => {
    const { rows: indexes } = await migrator.query<{ indexname: string; unique: boolean }>(
      `SELECT i.indexname, ix.indisunique AS unique FROM pg_indexes i
         JOIN pg_class c ON c.relname = i.indexname JOIN pg_index ix ON ix.indexrelid = c.oid
        WHERE i.schemaname = 'app' ORDER BY 1`,
    );
    const unique = indexes.filter(row => row.unique).map(row => row.indexname);
    for (const name of [
      "demo_runs_one_active",
      "orders_idempotency",
      "payment_intents_one_per_order",
      "payments_one_per_order",
      "payments_real_authorization_identity",
      "payments_simulated_authorization_identity",
      "payments_credited_transaction",
      "payments_simulated_receipt",
      "simulated_settlements_identity",
      "admission_outbox_one_per_order",
      "job_attempts_generation",
      "results_pkey",
      "events_pk",
      "lab_commands_one_pending",
      "lab_checkpoints_once",
      "local_sessions_pkey",
    ]) {
      expect(unique, name).toContain(name);
    }
    const { rows: deferred } = await migrator.query<{ tgname: string }>(
      "SELECT tgname FROM pg_trigger WHERE tgdeferrable AND tginitdeferred AND NOT tgisinternal ORDER BY 1",
    );
    expect(deferred.map(row => row.tgname)).toEqual([
      "admission_outbox_requires_admission",
      "orders_admission_and_completion",
      "payments_order_state",
      "results_require_completion",
    ]);
    const { rows: truncateGuards } = await migrator.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM pg_trigger WHERE tgname LIKE '%_no_truncate' AND NOT tgisinternal",
    );
    expect(truncateGuards[0]!.n).toBe(11);
    evidence.record("indexes_and_invariants", { uniqueIndexes: unique.length, deferredInvariantTriggers: deferred.length, truncateGuards: truncateGuards[0]!.n });
  });
});
