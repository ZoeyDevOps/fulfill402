import type pg from "pg";
import { MILESTONE, SIMULATED_PAYMENTS_LABEL, type PaymentMode } from "@fulfill402/contracts";
import type { SchemaStatus } from "@fulfill402/db";
import type { HealthProbe } from "./app.ts";

const PING_TIMEOUT_MS = 2000;

/**
 * Health is a live database ping plus the schema result the API verified before it started
 * serving (it refuses to start otherwise). It reports what M1 cannot do, never more.
 */
export function createHealthProbe(pool: pg.Pool, schema: SchemaStatus, paymentMode: PaymentMode): HealthProbe {
  return async () => {
    let timer: NodeJS.Timeout | undefined;
    const reachable = await Promise.race([
      pool.query("SELECT 1").then(
        () => true,
        () => false,
      ),
      new Promise<boolean>(resolve => {
        timer = setTimeout(() => resolve(false), PING_TIMEOUT_MS);
      }),
    ]);
    clearTimeout(timer);
    return {
      status: reachable ? 200 : 503,
      body: {
        service: "fulfill402-api",
        status: reachable ? "ready" : "unavailable",
        milestone: MILESTONE,
        paymentMode,
        paymentsLabel: SIMULATED_PAYMENTS_LABEL,
        capabilities: { purchases: "simulated_admission", execution: "not_implemented" },
        database: reachable ? "ok" : "unreachable",
        schema: { compatible: true, version: schema.schemaVersion, queue: schema.queue },
        checkedAt: new Date().toISOString(),
      },
    };
  };
}
