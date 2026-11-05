import { PgBoss } from "pg-boss";
import { QUEUE, SafeError } from "@fulfill402/contracts";
import type { ConnectionInfo } from "./connection.ts";

/**
 * pg-boss setup through its public API only. Its tables are private to the library: domain code
 * never reads them, and only these functions and `openReportQueue` touch the queue schema.
 */
function boss(info: ConnectionInfo, applicationName: string, migrate: boolean, supervise = false): PgBoss {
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
    supervise,
    ...(supervise ? { ...QUEUE.supervisor } : {}),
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

/** One queue delivery as the worker receives it. `retryCount` identifies the attempt it holds. */
export interface Delivery {
  notificationId: string;
  orderId: string;
  retryCount: number;
  /** The job's own retry limit: the delivery with `retryCount === retryLimit` is its last. */
  retryLimit: number;
}

export type NotificationState = "created" | "retry" | "active" | "completed" | "cancelled" | "failed" | "missing";

/**
 * The domain's only door to pg-boss jobs (M3). A notification is a hint to look at one order: its
 * id is the admission outbox row id, so republishing a row cannot add a second job while the first
 * is retained, and any duplicate that does arrive is fenced by the order's generation.
 */
export interface ReportQueue {
  /** Publishes the order's notification; false when a job with this id already exists. */
  publish(notificationId: string, orderId: string): Promise<boolean>;
  /** Consumes deliveries one at a time; a handler that throws makes pg-boss retry within the job's limit. */
  consume(handler: (delivery: Delivery) => Promise<void>): Promise<void>;
  /** The job's state through the public API; `missing` when pg-boss no longer holds it. */
  notificationState(notificationId: string): Promise<NotificationState>;
  stop(): Promise<void>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Opens a started queue handle as the runtime role. `supervise` runs pg-boss maintenance with the
 * M0 intervals (retry of expired and heartbeat-lost jobs); exactly one long-lived process does it.
 */
export async function openReportQueue(
  runtime: ConnectionInfo,
  applicationName: string,
  options: { supervise?: boolean } = {},
): Promise<ReportQueue> {
  const instance = boss(runtime, applicationName, false, options.supervise ?? false);
  try {
    await instance.start();
  } catch {
    await instance.stop({ graceful: false, close: true }).catch(() => undefined);
    throw new SafeError("queue_schema_incompatible", "the queue could not be started");
  }
  return {
    async publish(notificationId, orderId) {
      return (await instance.send(QUEUE.name, { orderId }, { id: notificationId })) !== null;
    },
    async consume(handler) {
      const { batchSize, pollingIntervalSeconds } = QUEUE.worker;
      await instance.work<{ orderId?: unknown }, void, { batchSize: number; pollingIntervalSeconds: number; includeMetadata: true }>(QUEUE.name, { batchSize, pollingIntervalSeconds, includeMetadata: true }, async jobs => {
        for (const job of jobs) {
          const orderId = job.data?.orderId;
          // A malformed notification can never succeed; failing it lets the job's limit end it.
          if (typeof orderId !== "string" || !UUID.test(orderId)) throw new SafeError("invalid_request", "the notification is malformed");
          await handler({ notificationId: job.id, orderId, retryCount: job.retryCount, retryLimit: job.retryLimit });
        }
      });
    },
    async notificationState(notificationId) {
      return (await instance.getJobById(QUEUE.name, notificationId))?.state ?? "missing";
    },
    async stop() {
      await instance.stop({ graceful: false, close: true }).catch(() => undefined);
    },
  };
}
