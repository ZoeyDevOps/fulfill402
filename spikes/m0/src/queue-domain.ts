import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type pg from "pg";

/**
 * M0 queue spike domain: just enough of the order/attempt/result contract in
 * docs/03_DATA_AND_STATES.md to test generation fencing next to pg-boss.
 * The fixture report bytes stand in for M1 report generation.
 */
export const QUEUE_SCHEMA_SQL = `
DROP SCHEMA IF EXISTS m0_queue CASCADE;
CREATE SCHEMA m0_queue;
CREATE TABLE m0_queue.orders (
  id uuid PRIMARY KEY,
  state text NOT NULL CHECK (state IN ('QUEUED', 'RUNNING', 'COMPLETED')),
  current_generation integer NOT NULL DEFAULT 0
);
CREATE TABLE m0_queue.job_attempts (
  order_id uuid NOT NULL REFERENCES m0_queue.orders (id),
  generation integer NOT NULL,
  queue_job_id uuid NOT NULL,
  queue_retry_count integer NOT NULL,
  pid integer NOT NULL,
  state text NOT NULL CHECK (state IN ('RUNNING', 'SUCCEEDED', 'ABANDONED', 'STALE')),
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz,
  PRIMARY KEY (order_id, generation)
);
CREATE TABLE m0_queue.results (
  order_id uuid PRIMARY KEY REFERENCES m0_queue.orders (id),
  generation integer NOT NULL,
  sha256 text NOT NULL,
  canonical_json_text text NOT NULL
);
CREATE TABLE m0_queue.diagnostics (
  id bigserial PRIMARY KEY,
  order_id uuid NOT NULL,
  generation integer NOT NULL,
  event text NOT NULL,
  at timestamptz NOT NULL DEFAULT clock_timestamp()
);
`;

const reportBytes = readFileSync(new URL("../../../fixtures/expected-report.json", import.meta.url), "utf8");
export const REPORT_SHA256 = createHash("sha256").update(reportBytes, "utf8").digest("hex");

async function transaction<T>(pool: pg.Pool, work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export type Claim = { kind: "claimed"; generation: number } | { kind: "already_completed" };

/** Boundary 4: claim a new generation, supersede older attempts, record the attempt. */
export function claimGeneration(
  pool: pg.Pool,
  orderId: string,
  queueJobId: string,
  queueRetryCount: number,
): Promise<Claim> {
  return transaction(pool, async client => {
    const { rows } = await client.query(
      "SELECT state FROM m0_queue.orders WHERE id = $1 FOR UPDATE",
      [orderId],
    );
    if (rows[0].state === "COMPLETED") return { kind: "already_completed" };
    const claimed = await client.query(
      `UPDATE m0_queue.orders SET state = 'RUNNING', current_generation = current_generation + 1
        WHERE id = $1 RETURNING current_generation`,
      [orderId],
    );
    const generation = claimed.rows[0].current_generation as number;
    await client.query(
      `UPDATE m0_queue.job_attempts SET state = 'ABANDONED', finished_at = clock_timestamp()
        WHERE order_id = $1 AND state = 'RUNNING'`,
      [orderId],
    );
    await client.query(
      `INSERT INTO m0_queue.job_attempts (order_id, generation, queue_job_id, queue_retry_count, pid, state)
       VALUES ($1, $2, $3, $4, $5, 'RUNNING')`,
      [orderId, generation, queueJobId, queueRetryCount, process.pid],
    );
    return { kind: "claimed", generation };
  });
}

export type Publication = "published" | "stale_generation" | "already_completed";

/** Boundary 5: publish the unique result only if this generation is still current. */
export function publishResult(pool: pg.Pool, orderId: string, generation: number): Promise<Publication> {
  return transaction(pool, async client => {
    const { rows } = await client.query(
      "SELECT state, current_generation FROM m0_queue.orders WHERE id = $1 FOR UPDATE",
      [orderId],
    );
    const order = rows[0] as { state: string; current_generation: number };
    if (order.state === "COMPLETED") {
      await client.query(
        "INSERT INTO m0_queue.diagnostics (order_id, generation, event) VALUES ($1, $2, 'late_duplicate_ignored')",
        [orderId, generation],
      );
      return "already_completed";
    }
    if (order.current_generation !== generation) {
      await client.query(
        `UPDATE m0_queue.job_attempts SET state = 'STALE', finished_at = clock_timestamp()
          WHERE order_id = $1 AND generation = $2`,
        [orderId, generation],
      );
      await client.query(
        "INSERT INTO m0_queue.diagnostics (order_id, generation, event) VALUES ($1, $2, 'stale_completion_rejected')",
        [orderId, generation],
      );
      return "stale_generation";
    }
    await client.query(
      `INSERT INTO m0_queue.results (order_id, generation, sha256, canonical_json_text) VALUES ($1, $2, $3, $4)`,
      [orderId, generation, REPORT_SHA256, reportBytes],
    );
    await client.query("UPDATE m0_queue.orders SET state = 'COMPLETED' WHERE id = $1", [orderId]);
    await client.query(
      `UPDATE m0_queue.job_attempts SET state = 'SUCCEEDED', finished_at = clock_timestamp()
        WHERE order_id = $1 AND generation = $2`,
      [orderId, generation],
    );
    return "published";
  });
}
