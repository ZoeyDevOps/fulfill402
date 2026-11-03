import { randomBytes } from "node:crypto";
import pg from "pg";
import type { ConnectionInfo } from "./connection.ts";
import { setupDatabase, type SetupResult } from "./setup.ts";

/**
 * Integration-test support. Tests need F402_TEST_ADMIN_URL: a role with CREATEDB and CREATEROLE
 * (or a superuser) on a disposable PostgreSQL 17 server. Each test database gets its own random
 * name and its own migration and runtime roles, and is dropped with them afterwards.
 */
export function testAdminInfo(): ConnectionInfo {
  const raw = process.env["F402_TEST_ADMIN_URL"];
  if (!raw) {
    throw new Error(
      "F402_TEST_ADMIN_URL is required for integration tests: a CREATEDB/CREATEROLE role on a disposable PostgreSQL 17 server (see docs/M1_TOOLKIT.md)",
    );
  }
  const url = new URL(raw);
  return {
    host: url.hostname,
    port: Number(url.port || 5432),
    database: decodeURIComponent(url.pathname.slice(1)) || "postgres",
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
  };
}

export interface TestDatabase {
  database: string;
  /** The administrative role, connected to the test database. */
  admin: ConnectionInfo;
  migrator: ConnectionInfo;
  runtime: ConnectionInfo;
  drop(): Promise<void>;
}

async function adminQuery(info: ConnectionInfo, sql: string): Promise<void> {
  const client = new pg.Client({ ...info, application_name: "fulfill402-test-admin" });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

/** Creates an empty UTF-8 database; roles are created later by provisioning. */
export async function createTestDatabase(): Promise<TestDatabase> {
  const admin = testAdminInfo();
  const database = `f402_test_${randomBytes(4).toString("hex")}`;
  const password = () => randomBytes(24).toString("hex");
  const at = (user: string): ConnectionInfo => ({ host: admin.host, port: admin.port, database, user, password: password() });
  await adminQuery(admin, `CREATE DATABASE ${database} ENCODING 'UTF8' TEMPLATE template0`);
  const migrator = at(`${database}_migrator`);
  const runtime = at(`${database}_app`);
  return {
    database,
    admin: { ...admin, database },
    migrator,
    runtime,
    async drop() {
      await adminQuery(admin, `DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
      await adminQuery(admin, `DROP ROLE IF EXISTS ${migrator.user}`);
      await adminQuery(admin, `DROP ROLE IF EXISTS ${runtime.user}`);
    },
  };
}

/** A test database after the full schema step (provisioning, migrations, queue, access). */
export async function createMigratedTestDatabase(): Promise<TestDatabase & { setup: SetupResult }> {
  const db = await createTestDatabase();
  try {
    const setup = await setupDatabase({ admin: db.admin, migrator: db.migrator, runtime: db.runtime });
    return { ...db, setup };
  } catch (error) {
    await db.drop().catch(() => undefined);
    throw error;
  }
}

/** Drops every database even if one drop fails, then reports the first failure. */
export async function dropAll(databases: readonly TestDatabase[]): Promise<void> {
  const results = await Promise.allSettled(databases.map(db => db.drop()));
  const failure = results.find(result => result.status === "rejected");
  if (failure) throw (failure as PromiseRejectedResult).reason;
}

/** A gate that a test opens explicitly; used instead of sleeps to order concurrent work. */
export function createGate(): { opened: Promise<void>; open(): void } {
  let open!: () => void;
  const opened = new Promise<void>(resolve => {
    open = resolve;
  });
  return { opened, open };
}

/** Polls an observable condition (not a fixed delay) until it holds or the timeout expires. */
export async function waitFor(condition: () => Promise<boolean>, label: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}
