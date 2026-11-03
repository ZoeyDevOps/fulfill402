import pg from "pg";
import { SafeError } from "@fulfill402/contracts";

/** Everything needed to open a connection. Built from settings plus a secret file; never logged. */
export interface ConnectionInfo {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
}

export interface PoolOptions {
  applicationName: string;
  max?: number;
}

/** Session-wide backstop; run transactions set tighter limits locally. */
const SESSION_OPTIONS = "-c idle_in_transaction_session_timeout=15000 -c lock_timeout=10000";

export function clientConfig(info: ConnectionInfo, applicationName: string): pg.ClientConfig {
  return {
    host: info.host,
    port: info.port,
    database: info.database,
    user: info.user,
    password: info.password,
    application_name: applicationName,
    connectionTimeoutMillis: 5000,
    options: SESSION_OPTIONS,
  };
}

export function createPool(info: ConnectionInfo, options: PoolOptions): pg.Pool {
  const pool = new pg.Pool({ ...clientConfig(info, options.applicationName), max: options.max ?? 5, idleTimeoutMillis: 30_000 });
  // An idle client that loses its connection must not crash the process; the next query reconnects.
  pool.on("error", () => undefined);
  return pool;
}

export async function connectClient(info: ConnectionInfo, applicationName: string): Promise<pg.Client> {
  const client = new pg.Client(clientConfig(info, applicationName));
  client.on("error", () => undefined);
  try {
    await client.connect();
  } catch (error) {
    await client.end().catch(() => undefined);
    const state = sqlState(error);
    // A refused login (class 28) or a missing database (3D000) will not fix itself by waiting.
    if (state?.startsWith("28") || state === "3D000") {
      throw new SafeError("database_login_failed", `the database refused the connection (SQLSTATE ${state})`);
    }
    throw new SafeError("database_unreachable", "could not connect to the database");
  }
  return client;
}

interface Queryable {
  query<R extends pg.QueryResultRow = pg.QueryResultRow>(text: string, values?: unknown[]): Promise<pg.QueryResult<R>>;
}

/** Refuses anything but PostgreSQL 17 with UTF-8 server encoding. */
export async function assertSupportedServer(db: Queryable): Promise<{ version: string }> {
  const { rows } = await db.query<{ num: string; version: string; encoding: string }>(
    "SELECT current_setting('server_version_num') AS num, current_setting('server_version') AS version, current_setting('server_encoding') AS encoding",
  );
  const row = rows[0]!;
  const major = Math.floor(Number(row.num) / 10_000);
  if (major !== 17) throw new SafeError("unsupported_database", `PostgreSQL 17 is required; the server is major version ${major}`);
  if (row.encoding !== "UTF8") throw new SafeError("unsupported_database", "the database server encoding must be UTF8");
  return { version: row.version };
}

/** Postgres error codes the domain guards raise (see migrations/0001_foundation.sql). */
export const GUARD_SQLSTATE = {
  immutable: "F4001",
  appendOnly: "F4002",
  transition: "F4003",
  deferredInvariant: "F4004",
  generationFence: "F4005",
  insertPrecondition: "F4006",
} as const;

export function sqlState(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : undefined;
}
