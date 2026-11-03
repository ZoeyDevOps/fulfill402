import { randomBytes, randomUUID } from "node:crypto";
import type pg from "pg";

/**
 * Direct row inserts for migration-level constraint tests. They exercise the schema contract only;
 * they are not the purchase, admission or execution workflows of later milestones.
 */
export interface Db {
  query<R extends pg.QueryResultRow = pg.QueryResultRow>(text: string, values?: unknown[]): Promise<pg.QueryResult<R>>;
}

export const hex = (bytes: number) => randomBytes(bytes).toString("hex");
export const address = () => `0x${hex(20)}`;
export const nonce = () => `0x${hex(32)}`;
export const USDC = "0x036cbd53842c5426634e7929541ec2318f3dcf7e";
export const FIXTURE_HASH = "48f6aad2f7b4249d827d3611281c2cfe6ec89b8e71a01b48f6cebd95472abc83";

export async function insertRun(db: Db, mode: "simulated" | "base-sepolia" = "simulated"): Promise<string> {
  const id = randomUUID();
  await db.query("INSERT INTO app.demo_runs (id, payment_mode, fixture_hash) VALUES ($1, $2, $3)", [id, mode, FIXTURE_HASH]);
  return id;
}

export async function endRun(db: Db, runId: string): Promise<void> {
  await db.query("UPDATE app.demo_runs SET state = 'COMPLETED', ended_at = now() WHERE id = $1 AND state = 'ACTIVE'", [runId]);
}

export async function insertOrder(db: Db, runId: string, overrides: Record<string, unknown> = {}): Promise<string> {
  const row = {
    id: randomUUID(),
    run_id: runId,
    buyer_id: "buyer",
    idempotency_key: `key_${hex(12)}`,
    input_hash: hex(32),
    job_type: "csv-report-v1",
    dataset_version: "synthetic-sales-v1",
    ...overrides,
  };
  const columns = Object.keys(row);
  await db.query(
    `INSERT INTO app.orders (${columns.join(", ")}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(", ")})`,
    Object.values(row),
  );
  return row.id;
}

export async function insertIntent(db: Db, orderId: string, overrides: Record<string, unknown> = {}): Promise<string> {
  const row = {
    id: randomUUID(),
    order_id: orderId,
    network: "eip155:84532",
    asset: USDC,
    pay_to: address(),
    amount_atomic: "10000",
    scheme: "exact",
    resource_url: `http://127.0.0.1:3402/api/orders/${orderId}/purchase`,
    quote_expires_at: new Date(Date.now() + 10 * 60_000),
    confirmation_depth: 2,
    ...overrides,
  };
  const columns = Object.keys(row);
  await db.query(
    `INSERT INTO app.payment_intents (${columns.join(", ")}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(", ")})`,
    Object.values(row),
  );
  return row.id;
}

export interface PaymentRow {
  id: string;
  payer: string;
  nonce: string;
}

export async function insertPayment(
  db: Db,
  orderId: string,
  intentId: string,
  mode: "simulated" | "base-sepolia",
  overrides: Record<string, unknown> = {},
): Promise<PaymentRow> {
  const row = {
    id: randomUUID(),
    order_id: orderId,
    intent_id: intentId,
    mode,
    network: "eip155:84532",
    asset: USDC,
    payer: address(),
    nonce: nonce(),
    authorization_digest: hex(32),
    valid_after: "0",
    valid_before: String(Math.floor(Date.now() / 1000) + 600),
    ...overrides,
  };
  const columns = Object.keys(row);
  await db.query(
    `INSERT INTO app.payments (${columns.join(", ")}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(", ")})`,
    Object.values(row),
  );
  return { id: row.id, payer: row.payer, nonce: row.nonce };
}

/** Binds an authorization and moves its order to PAYMENT_PENDING in one committed transaction. */
export async function bindPayment(
  pool: pg.Pool,
  orderId: string,
  intentId: string,
  mode: "simulated" | "base-sepolia",
  overrides: Record<string, unknown> = {},
): Promise<PaymentRow> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const payment = await insertPayment(client, orderId, intentId, mode, overrides);
    await client.query("UPDATE app.orders SET state = 'PAYMENT_PENDING' WHERE id = $1", [orderId]);
    await client.query("COMMIT");
    return payment;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

/** Moves a payment PREPARED -> SUBMITTING -> SETTLED with the evidence its mode requires. */
export async function settle(db: Db, paymentId: string, mode: "simulated" | "base-sepolia", txHash = `0x${hex(32)}`): Promise<void> {
  if (mode === "base-sepolia") {
    await db.query("UPDATE app.payments SET state = 'SUBMITTING', dispatch_started_at = now(), scan_from_block = 100 WHERE id = $1", [paymentId]);
    await db.query(
      "UPDATE app.payments SET state = 'SETTLED', tx_hash = $2, receipt_block_hash = $3, confirmed_at = now() WHERE id = $1",
      [paymentId, txHash, `0x${hex(32)}`],
    );
  } else {
    await db.query("UPDATE app.payments SET state = 'SUBMITTING', dispatch_started_at = now() WHERE id = $1", [paymentId]);
    await db.query("UPDATE app.payments SET state = 'SETTLED', simulated_receipt_id = $2, confirmed_at = now() WHERE id = $1", [
      paymentId,
      `sim_${hex(16)}`,
    ]);
  }
}

/** An order that is paid and admitted (QUEUED with its outbox row), committed. */
export async function admittedOrder(
  pool: pg.Pool,
  runId: string,
  mode: "simulated" | "base-sepolia" = "simulated",
  txHash?: string,
): Promise<string> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const orderId = await insertOrder(client, runId);
    const intentId = await insertIntent(client, orderId);
    const payment = await insertPayment(client, orderId, intentId, mode);
    await client.query("UPDATE app.orders SET state = 'PAYMENT_PENDING' WHERE id = $1", [orderId]);
    await settle(client, payment.id, mode, txHash);
    await client.query("UPDATE app.orders SET state = 'QUEUED' WHERE id = $1", [orderId]);
    await client.query("INSERT INTO app.admission_outbox (id, order_id) VALUES ($1, $2)", [randomUUID(), orderId]);
    await client.query("COMMIT");
    return orderId;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

/** Claims the next generation for an order and records its attempt, committed. */
export async function claim(pool: pg.Pool, orderId: string): Promise<{ generation: number; attemptId: string }> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<{ current_generation: number }>(
      "UPDATE app.orders SET state = 'RUNNING', current_generation = current_generation + 1 WHERE id = $1 RETURNING current_generation",
      [orderId],
    );
    const generation = rows[0]!.current_generation;
    const attemptId = randomUUID();
    await client.query(
      "INSERT INTO app.job_attempts (id, order_id, generation, queue_job_id, queue_retry_count) VALUES ($1, $2, $3, $4, $5)",
      [attemptId, orderId, generation, randomUUID(), generation - 1],
    );
    await client.query("COMMIT");
    return { generation, attemptId };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
