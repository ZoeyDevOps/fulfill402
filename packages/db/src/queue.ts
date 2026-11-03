import { PgBoss } from "pg-boss";
import { QUEUE, SafeError } from "@fulfill402/contracts";
import type { ConnectionInfo } from "./connection.ts";

/**
 * pg-boss setup through its public API only. Its tables are private to the library: domain code
 * never reads them, and only these functions and (from M3) its job API touch the queue schema.
 */
function boss(info: ConnectionInfo, applicationName: string, migrate: boolean): PgBoss {
  const instance = new PgBoss({
    host: info.host,
    port: info.port,
    database: info.database,
    user: info.user,
    password: info.password,
    application_name: applicationName,
    schema: QUEUE.schema,
    max: 2,
    migrate,
    supervise: false,
    schedule: false,
    registerInstance: false,
  });
  // pg-boss reports background errors as events; startup and setup failures still reject.
  instance.on("error", () => undefined);
  return instance;
}

function matchesMeasuredOptions(queue: Record<string, unknown> | null): boolean {
  if (!queue) return false;
  return Object.entries(QUEUE.options).every(([key, value]) => queue[key] === value);
}

/** Installs or migrates the queue schema and reconciles the report queue to the M0 settings. */
export async function installQueue(migrator: ConnectionInfo): Promise<void> {
  const instance = boss(migrator, "fulfill402-migrate-queue", true);
  try {
    await instance.start();
    await instance.createQueue(QUEUE.name, { ...QUEUE.options });
    await instance.updateQueue(QUEUE.name, { ...QUEUE.options });
    const queue = await instance.getQueue(QUEUE.name);
    if (!matchesMeasuredOptions(queue as unknown as Record<string, unknown> | null)) {
      throw new SafeError("queue_schema_incompatible", "the report queue does not have the measured settings");
    }
  } finally {
    await instance.stop({ graceful: false, close: true }).catch(() => undefined);
  }
}

/**
 * Startup check as the runtime role: pg-boss refuses to start without migration when its schema
 * version differs from the installed library, its drift report must be clean, and the report queue
 * must carry the measured settings. No queue work starts here.
 */
export async function checkQueue(runtime: ConnectionInfo): Promise<void> {
  const instance = boss(runtime, "fulfill402-queue-check", false);
  try {
    try {
      await instance.start();
    } catch {
      throw new SafeError("queue_schema_incompatible", "the queue schema is missing or needs migration");
    }
    // pg-boss's own comparison of its tables, indexes and functions with what this version expects.
    if (!(await instance.detectSchemaDrift()).ok) {
      throw new SafeError("queue_schema_incompatible", "the queue schema differs from what pg-boss expects");
    }
    const queue = await instance.getQueue(QUEUE.name);
    if (!matchesMeasuredOptions(queue as unknown as Record<string, unknown> | null)) {
      throw new SafeError("queue_schema_incompatible", "the report queue is missing or does not have the measured settings");
    }
  } finally {
    await instance.stop({ graceful: false, close: true }).catch(() => undefined);
  }
}
