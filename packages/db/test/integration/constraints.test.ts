import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createEvidenceLog } from "@fulfill402/contracts/evidence";
import { createPool, GUARD_SQLSTATE as S, sqlState } from "../../src/index.ts";
import { createMigratedTestDatabase, dropAll, waitFor, type TestDatabase } from "../../src/testing.ts";
import { admittedOrder, bindPayment, claim, endRun, hex, insertIntent, insertOrder, insertPayment, insertRun, nonce, settle, USDC, type Db } from "./rows.ts";

/**
 * Migration-level contract tests, run as the runtime role. They show what the schema refuses on
 * its own; they do not implement or prove the purchase, admission or execution workflows.
 */
const evidence = createEvidenceLog("constraints");
const observed: Record<string, string> = {};
let db: TestDatabase;
let pool: pg.Pool;

beforeAll(async () => {
  db = await createMigratedTestDatabase();
  pool = createPool(db.runtime, { applicationName: "test-constraints", max: 4 });
});

afterAll(async () => {
  evidence.record("refusals", observed);
  evidence.flush();
  await pool?.end();
  if (db) await dropAll([db]);
});

/** Runs the statements and returns the SQLSTATE the database refused them with. */
async function refused(label: string, work: (client: pg.PoolClient) => Promise<unknown>): Promise<string> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await work(client);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    const code = sqlState(error);
    if (!code) throw error;
    observed[label] = code;
    return code;
  } finally {
    client.release();
  }
  throw new Error(`${label}: expected the database to refuse`);
}

async function inTransaction(work: (client: pg.PoolClient) => Promise<void>): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await work(client);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function withRun<T>(mode: "simulated" | "base-sepolia", work: (runId: string) => Promise<T>): Promise<T> {
  const runId = await insertRun(pool, mode);
  try {
    return await work(runId);
  } finally {
    await endRun(pool, runId);
  }
}

describe("runs", () => {
  it("allows one active run at a time", async () => {
    await withRun("simulated", async () => {
      expect(await refused("second_active_run", c => insertRun(c))).toBe("23505");
    });
    await withRun("simulated", async () => undefined);
  });

  it("keeps run identity immutable and only ends active runs", async () => {
    await withRun("simulated", async runId => {
      expect(await refused("run_mode_change", c => c.query("UPDATE app.demo_runs SET payment_mode = 'base-sepolia' WHERE id = $1", [runId]))).toBe(S.immutable);
      expect(await refused("run_seq_rewind", c => c.query("UPDATE app.demo_runs SET next_event_seq = 0 WHERE id = $1", [runId]))).toBe(S.immutable);
      expect(await refused("run_delete", c => c.query("DELETE FROM app.demo_runs WHERE id = $1", [runId]))).toBe("42501");
    });
    const ended = await insertRun(pool);
    await endRun(pool, ended);
    expect(await refused("run_reactivate", c => c.query("UPDATE app.demo_runs SET state = 'ACTIVE', ended_at = NULL WHERE id = $1", [ended]))).toBe(S.immutable);
  });
});

describe("orders", () => {
  it("keeps one order per run, buyer and idempotency key", async () => {
    await withRun("simulated", async runId => {
      await insertOrder(pool, runId, { idempotency_key: "duplicate_key_0001" });
      expect(await refused("duplicate_idempotency_key", c => insertOrder(c, runId, { idempotency_key: "duplicate_key_0001" }))).toBe("23505");
      await insertOrder(pool, runId, { idempotency_key: "duplicate_key_0001", buyer_id: "other-buyer" });
    });
  });

  it("keeps ownership and input immutable", async () => {
    await withRun("simulated", async runId => {
      const orderId = await insertOrder(pool, runId);
      for (const [column, value] of [["buyer_id", "intruder"], ["input_hash", hex(32)], ["idempotency_key", "another_key_00001"], ["run_id", randomUUID()]]) {
        expect(await refused(`order_${column}_change`, c => c.query(`UPDATE app.orders SET ${column} = $2 WHERE id = $1`, [orderId, value]))).toBe(S.immutable);
      }
    });
  });

  it("enforces the documented state machine and generation rule", async () => {
    await withRun("simulated", async runId => {
      const orderId = await insertOrder(pool, runId);
      expect(await refused("order_unknown_state", c => c.query("UPDATE app.orders SET state = 'PAID' WHERE id = $1", [orderId]))).toBe(S.transition);
      expect(await refused("order_skip_to_queued", c => c.query("UPDATE app.orders SET state = 'QUEUED' WHERE id = $1", [orderId]))).toBe(S.transition);
      expect(await refused("order_generation_without_claim", c => c.query("UPDATE app.orders SET current_generation = 1 WHERE id = $1", [orderId]))).toBe(S.generationFence);
      expect(await refused("order_insert_not_initial", c => insertOrder(c, runId, { state: "QUEUED" }))).toBe(S.insertPrecondition);
      expect(await refused("order_bad_job_type", c => insertOrder(c, runId, { job_type: "shell" }))).toBe("23514");
      expect(await refused("order_delete", c => c.query("DELETE FROM app.orders WHERE id = $1", [orderId]))).toBe("42501");
    });
    const ended = await insertRun(pool);
    await endRun(pool, ended);
    expect(await refused("order_in_ended_run", c => insertOrder(c, ended))).toBe(S.insertPrecondition);
  });
});

describe("quotes and amounts", () => {
  it("stores exact integer amounts and rejects fractions instead of rounding", async () => {
    await withRun("simulated", async runId => {
      const max = (2n ** 256n - 1n).toString();
      const orderId = await insertOrder(pool, runId);
      await insertIntent(pool, orderId, { amount_atomic: max });
      const { rows } = await pool.query<{ amount_atomic: string }>("SELECT amount_atomic FROM app.payment_intents WHERE order_id = $1", [orderId]);
      expect(rows[0]!.amount_atomic).toBe(max);
      for (const [label, amount] of [["fraction", "10000.5"], ["trailing_zero_scale", "10000.0"], ["zero", "0"], ["negative", "-1"], ["overflow", (2n ** 256n).toString()]]) {
        const other = await insertOrder(pool, runId);
        expect(await refused(`amount_${label}`, c => insertIntent(c, other, { amount_atomic: amount }))).toBe("23514");
      }
    });
  });

  it("keeps one immutable quote per order on the one supported network", async () => {
    await withRun("simulated", async runId => {
      const orderId = await insertOrder(pool, runId);
      const intentId = await insertIntent(pool, orderId);
      expect(await refused("second_quote", c => insertIntent(c, orderId))).toBe("23505");
      expect(await refused("quote_update", c => c.query("UPDATE app.payment_intents SET amount_atomic = 1 WHERE id = $1", [intentId]))).toBe("42501");
      const other = await insertOrder(pool, runId);
      expect(await refused("quote_mainnet", c => insertIntent(c, other, { network: "eip155:8453" }))).toBe("23514");
      expect(await refused("quote_uppercase_address", c => insertIntent(c, other, { asset: "0x036CbD53842c5426634e7929541eC2318f3dCF7e" }))).toBe("23514");
    });
  });
});

describe("payment binding", () => {
  it("binds a real authorization identity to one order across runs", async () => {
    const identity = { payer: `0x${hex(20)}`, nonce: nonce() };
    await withRun("base-sepolia", async runId => {
      const orderId = await insertOrder(pool, runId);
      await bindPayment(pool, orderId, await insertIntent(pool, orderId), "base-sepolia", identity);
      const other = await insertOrder(pool, runId);
      const otherIntent = await insertIntent(pool, other);
      expect(await refused("real_identity_other_order", c => insertPayment(c, other, otherIntent, "base-sepolia", identity))).toBe("23505");
    });
    await withRun("base-sepolia", async runId => {
      const orderId = await insertOrder(pool, runId);
      const intentId = await insertIntent(pool, orderId);
      expect(await refused("real_identity_later_run", c => insertPayment(c, orderId, intentId, "base-sepolia", identity))).toBe("23505");
    });
    // The same identity in simulated mode is a separate namespace and never enters the real index.
    await withRun("simulated", async runId => {
      const orderId = await insertOrder(pool, runId);
      await bindPayment(pool, orderId, await insertIntent(pool, orderId), "simulated", identity);
    });
  });

  it("keeps the binding immutable and mode-specific evidence separate", async () => {
    await withRun("simulated", async runId => {
      const orderId = await insertOrder(pool, runId);
      const intentId = await insertIntent(pool, orderId);
      const payment = await bindPayment(pool, orderId, intentId, "simulated");
      expect(await refused("payment_nonce_change", c => c.query("UPDATE app.payments SET nonce = $2 WHERE id = $1", [payment.id, nonce()]))).toBe(S.immutable);
      expect(await refused("payment_order_change", c => c.query("UPDATE app.payments SET order_id = $2 WHERE id = $1", [payment.id, randomUUID()]))).toBe(S.immutable);
      expect(await refused("simulated_tx_hash", c => c.query("UPDATE app.payments SET tx_hash = $2 WHERE id = $1", [payment.id, `0x${hex(32)}`]))).toBe("23514");
      expect(await refused("payment_skip_to_settled", c => c.query("UPDATE app.payments SET state = 'SETTLED', simulated_receipt_id = $2, confirmed_at = now() WHERE id = $1", [payment.id, `sim_${hex(16)}`]))).toBe(S.transition);
      expect(await refused("payment_mode_mismatch", async c => {
        const other = await insertOrder(c, runId);
        await insertPayment(c, other, await insertIntent(c, other), "base-sepolia");
      })).toBe(S.insertPrecondition);
      expect(await refused("payment_expired_quote", async c => {
        const other = await insertOrder(c, runId);
        const expired = await insertIntent(c, other, {
          created_at: new Date(Date.now() - 2 * 3_600_000),
          quote_expires_at: new Date(Date.now() - 3_600_000),
        });
        await insertPayment(c, other, expired, "simulated");
      })).toBe(S.insertPrecondition);
    });
    await withRun("base-sepolia", async runId => {
      const orderId = await insertOrder(pool, runId);
      const payment = await bindPayment(pool, orderId, await insertIntent(pool, orderId), "base-sepolia");
      expect(await refused("real_simulated_receipt", c => c.query("UPDATE app.payments SET simulated_receipt_id = $2 WHERE id = $1", [payment.id, `sim_${hex(16)}`]))).toBe("23514");
      expect(await refused("real_submit_without_scan_block", c => c.query("UPDATE app.payments SET state = 'SUBMITTING', dispatch_started_at = now() WHERE id = $1", [payment.id]))).toBe("23514");
      await pool.query("UPDATE app.payments SET state = 'SUBMITTING', dispatch_started_at = now(), scan_from_block = 7 WHERE id = $1", [payment.id]);
      expect(await refused("real_settled_without_receipt", c => c.query("UPDATE app.payments SET state = 'SETTLED', confirmed_at = now() WHERE id = $1", [payment.id]))).toBe("23514");
      expect(await refused("submitted_to_rejected", c => c.query("UPDATE app.payments SET state = 'REJECTED' WHERE id = $1", [payment.id]))).toBe(S.transition);
      await pool.query("UPDATE app.payments SET state = 'UNRESOLVED', error_code = 'settlement_pending' WHERE id = $1", [payment.id]);
      expect(await refused("scan_block_rewrite", c => c.query("UPDATE app.payments SET scan_from_block = 1 WHERE id = $1", [payment.id]))).toBe(S.immutable);
    });
  });

  it("credits a settled transaction to one payment", async () => {
    const txHash = `0x${hex(32)}`;
    await withRun("base-sepolia", async runId => {
      await admittedOrder(pool, runId, "base-sepolia", txHash);
      const second = await insertOrder(pool, runId);
      const secondPayment = await bindPayment(pool, second, await insertIntent(pool, second), "base-sepolia");
      expect(await refused("credited_tx_twice", c => settle(c, secondPayment.id, "base-sepolia", txHash))).toBe("23505");
    });
  });

  it("keeps the simulator journal immutable and unique", async () => {
    const row = [`0x${hex(20)}`, nonce(), `sim_${hex(16)}`, `0x${hex(20)}`];
    const insert = (c: Db, values: string[]) =>
      c.query(
        "INSERT INTO app.simulated_settlements (network, asset, payer, nonce, simulated_receipt_id, pay_to, amount_atomic) VALUES ('eip155:84532', $1, $2, $3, $4, $5, 10000)",
        [USDC, ...values],
      );
    await insert(pool, row);
    expect(await refused("simulated_identity_twice", c => insert(c, row))).toBe("23505");
    expect(await refused("simulated_journal_update", c => c.query("UPDATE app.simulated_settlements SET amount_atomic = 1 WHERE simulated_receipt_id = $1", [row[2]]))).toBe("42501");
    expect(await refused("simulated_receipt_like_tx_hash", c => insert(c, [`0x${hex(20)}`, nonce(), `0x${hex(32)}`, `0x${hex(20)}`]))).toBe("23514");
  });
});

describe("payment and order states move together", () => {
  it("refuses an order state that its payment row does not support, and the reverse", async () => {
    await withRun("simulated", async runId => {
      const fresh = async (c: Db) => {
        const orderId = await insertOrder(c, runId);
        return { orderId, intentId: await insertIntent(c, orderId) };
      };
      expect(await refused("binding_left_awaiting", async c => {
        const { orderId, intentId } = await fresh(c);
        await insertPayment(c, orderId, intentId, "simulated");
      })).toBe(S.deferredInvariant);
      expect(await refused("expired_with_binding", async c => {
        const { orderId, intentId } = await fresh(c);
        await insertPayment(c, orderId, intentId, "simulated");
        await c.query("UPDATE app.orders SET state = 'EXPIRED' WHERE id = $1", [orderId]);
      })).toBe(S.deferredInvariant);
      expect(await refused("pending_without_binding", async c => {
        const { orderId } = await fresh(c);
        await c.query("UPDATE app.orders SET state = 'PAYMENT_PENDING' WHERE id = $1", [orderId]);
      })).toBe(S.deferredInvariant);

      const { orderId, intentId } = await fresh(pool);
      const payment = await bindPayment(pool, orderId, intentId, "simulated");
      const setOrder = (c: Db, state: string) => c.query("UPDATE app.orders SET state = $2 WHERE id = $1", [orderId, state]);
      const setPayment = (c: Db, sql: string) => c.query(`UPDATE app.payments SET ${sql} WHERE id = $1`, [payment.id]);
      expect(await refused("order_rejected_alone", c => setOrder(c, "PAYMENT_REJECTED"))).toBe(S.deferredInvariant);
      expect(await refused("payment_rejected_alone", c => setPayment(c, "state = 'REJECTED', error_code = 'invalid_signature'"))).toBe(S.deferredInvariant);
      expect(await refused("unresolved_before_dispatch", c => setOrder(c, "PAYMENT_UNRESOLVED"))).toBe(S.deferredInvariant);
      await setPayment(pool, "state = 'SUBMITTING', dispatch_started_at = now()");
      expect(await refused("settled_without_admission", c => setPayment(c, `state = 'SETTLED', simulated_receipt_id = 'sim_${hex(16)}', confirmed_at = now()`))).toBe(S.deferredInvariant);

      // The documented paths commit: unresolved, then reconciled into one paid admission.
      await inTransaction(async c => {
        await setPayment(c, "state = 'UNRESOLVED', error_code = 'settlement_pending'");
        await setOrder(c, "PAYMENT_UNRESOLVED");
      });
      await inTransaction(async c => {
        await setPayment(c, `state = 'SETTLED', simulated_receipt_id = 'sim_${hex(16)}', confirmed_at = now()`);
        await setOrder(c, "QUEUED");
        await c.query("INSERT INTO app.admission_outbox (id, order_id) VALUES ($1, $2)", [randomUUID(), orderId]);
      });

      // A pre-dispatch rejection is recorded on both rows together.
      const other = await fresh(pool);
      const rejected = await bindPayment(pool, other.orderId, other.intentId, "simulated");
      await inTransaction(async c => {
        await c.query("UPDATE app.payments SET state = 'REJECTED', error_code = 'invalid_signature' WHERE id = $1", [rejected.id]);
        await c.query("UPDATE app.orders SET state = 'PAYMENT_REJECTED' WHERE id = $1", [other.orderId]);
      });
      evidence.record("payment_order_binding", { reconciledAdmissionCommitted: true, rejectionCommittedOnBothRows: true });
    });
  });
});

describe("paid admission and completion", () => {
  it("makes admission and its outbox row inseparable", async () => {
    await withRun("simulated", async runId => {
      expect(await refused("queued_without_outbox", async c => {
        const orderId = await insertOrder(c, runId);
        const payment = await insertPayment(c, orderId, await insertIntent(c, orderId), "simulated");
        await c.query("UPDATE app.orders SET state = 'PAYMENT_PENDING' WHERE id = $1", [orderId]);
        await settle(c, payment.id, "simulated");
        await c.query("UPDATE app.orders SET state = 'QUEUED' WHERE id = $1", [orderId]);
      })).toBe(S.deferredInvariant);
      expect(await refused("outbox_without_admission", async c => {
        const orderId = await insertOrder(c, runId);
        await c.query("INSERT INTO app.admission_outbox (id, order_id) VALUES ($1, $2)", [randomUUID(), orderId]);
      })).toBe(S.deferredInvariant);
      expect(await refused("queued_without_settlement", async c => {
        const orderId = await insertOrder(c, runId);
        await insertPayment(c, orderId, await insertIntent(c, orderId), "simulated");
        await c.query("UPDATE app.orders SET state = 'PAYMENT_PENDING' WHERE id = $1", [orderId]);
        await c.query("UPDATE app.orders SET state = 'QUEUED' WHERE id = $1", [orderId]);
        await c.query("INSERT INTO app.admission_outbox (id, order_id) VALUES ($1, $2)", [randomUUID(), orderId]);
      })).toBe(S.deferredInvariant);

      const orderId = await admittedOrder(pool, runId);
      expect(await refused("second_outbox_row", c => c.query("INSERT INTO app.admission_outbox (id, order_id) VALUES ($1, $2)", [randomUUID(), orderId]))).toBe("23505");
      await pool.query("UPDATE app.admission_outbox SET state = 'DELIVERED', delivered_at = now(), dispatch_attempts = 1 WHERE order_id = $1", [orderId]);
      expect(await refused("outbox_redelivery", c => c.query("UPDATE app.admission_outbox SET state = 'PENDING', delivered_at = NULL WHERE order_id = $1", [orderId]))).toBe(S.immutable);
    });
  });

  it("fences attempts and results by generation and keeps one immutable result", async () => {
    await withRun("simulated", async runId => {
      const orderId = await admittedOrder(pool, runId);
      const first = await claim(pool, orderId);
      const second = await claim(pool, orderId);
      expect(second.generation).toBe(first.generation + 1);
      const insertAttempt = (c: pg.ClientBase, generation: number) =>
        c.query("INSERT INTO app.job_attempts (id, order_id, generation, queue_job_id, queue_retry_count) VALUES ($1, $2, $3, $4, 0)", [randomUUID(), orderId, generation, randomUUID()]);
      expect(await refused("attempt_for_old_generation", c => insertAttempt(c, first.generation))).toBe(S.generationFence);
      expect(await refused("attempt_duplicate_generation", c => insertAttempt(c, second.generation))).toBe("23505");
      await pool.query("UPDATE app.job_attempts SET state = 'RUNNING' WHERE id = $1", [first.attemptId]);
      expect(await refused("stale_attempt_succeeds", c => c.query("UPDATE app.job_attempts SET state = 'SUCCEEDED', finished_at = now() WHERE id = $1", [first.attemptId]))).toBe(S.generationFence);
      await pool.query("UPDATE app.job_attempts SET state = 'STALE', finished_at = now() WHERE id = $1", [first.attemptId]);

      const text = '{"by_category":[],"note":"café ☃","record_count":0}';
      const bytes = Buffer.from(text, "utf8");
      const sha = createHash("sha256").update(bytes).digest("hex");
      const insertResult = (c: pg.ClientBase, generation: number, body = text, hash = sha, length = bytes.length) =>
        c.query(
          "INSERT INTO app.results (order_id, generation, report_version, canonical_json_text, sha256, byte_length) VALUES ($1, $2, 'csv-report-v1', $3, $4, $5)",
          [orderId, generation, body, hash, length],
        );
      const complete = (c: pg.ClientBase) => c.query("UPDATE app.orders SET state = 'COMPLETED', completed_at = now() WHERE id = $1", [orderId]);

      expect(await refused("stale_generation_publishes", async c => {
        await insertResult(c, first.generation);
        await complete(c);
      })).toBe(S.generationFence);
      expect(await refused("result_then_reclaimed", async c => {
        // A result for the current generation, then a newer claim in the same transaction: the
        // completion check at commit compares the result's generation with the order's.
        await insertResult(c, second.generation);
        await c.query("UPDATE app.orders SET current_generation = current_generation + 1 WHERE id = $1", [orderId]);
        await complete(c);
      })).toBe(S.deferredInvariant);
      expect(await refused("result_without_completion", c => insertResult(c, second.generation))).toBe(S.deferredInvariant);
      expect(await refused("completion_without_result", c => complete(c))).toBe(S.deferredInvariant);
      expect(await refused("result_hash_mismatch", async c => {
        await insertResult(c, second.generation, text, hex(32));
        await complete(c);
      })).toBe("23514");
      expect(await refused("result_length_mismatch", async c => {
        await insertResult(c, second.generation, text, sha, bytes.length - 1);
        await complete(c);
      })).toBe("23514");
      const oversized = `{"x":"${"a".repeat(65_536)}"}`;
      expect(await refused("result_oversized", async c => {
        await insertResult(c, second.generation, oversized, createHash("sha256").update(oversized).digest("hex"), Buffer.byteLength(oversized));
        await complete(c);
      })).toBe("23514");

      await inTransaction(async c => {
        await c.query("UPDATE app.job_attempts SET state = 'RUNNING' WHERE id = $1", [second.attemptId]);
        await insertResult(c, second.generation);
        await complete(c);
        await c.query("UPDATE app.job_attempts SET state = 'SUCCEEDED', finished_at = now() WHERE id = $1", [second.attemptId]);
      });
      const { rows } = await pool.query<{ canonical_json_text: string; sha256: string; byte_length: number }>(
        "SELECT canonical_json_text, sha256, byte_length FROM app.results WHERE order_id = $1",
        [orderId],
      );
      // The stored text is returned byte-for-byte; its hash is the hash of exactly those bytes.
      expect(Buffer.from(rows[0]!.canonical_json_text, "utf8").equals(bytes)).toBe(true);
      expect(rows[0]!.sha256).toBe(sha);
      expect(rows[0]!.byte_length).toBe(bytes.length);

      expect(await refused("second_result", c => insertResult(c, second.generation))).toBe("23505");
      expect(await refused("result_update", c => c.query("UPDATE app.results SET canonical_json_text = '{}' WHERE order_id = $1", [orderId]))).toBe("42501");
      expect(await refused("completed_order_reopened", c => c.query("UPDATE app.orders SET state = 'RUNNING', current_generation = current_generation + 1 WHERE id = $1", [orderId]))).toBe(S.transition);
      evidence.record("stored_result", { textByteIdentical: true, hashOfStoredBytes: true, byteLength: bytes.length });
    });
  });
});

describe("generation fence under concurrency", () => {
  it("holds a concurrent claim until an in-flight publication of the current generation ends", async () => {
    await withRun("simulated", async runId => {
      const orderId = await admittedOrder(pool, runId);
      const { generation } = await claim(pool, orderId);
      const text = '{"record_count":0}';
      const sha = createHash("sha256").update(text).digest("hex");
      const publisher = await pool.connect();
      try {
        await publisher.query("BEGIN");
        await publisher.query(
          "INSERT INTO app.results (order_id, generation, report_version, canonical_json_text, sha256, byte_length) VALUES ($1, $2, 'csv-report-v1', $3, $4, $5)",
          [orderId, generation, text, sha, Buffer.byteLength(text)],
        );
        const claimer = claim(pool, orderId);
        await waitFor(async () => {
          const { rows } = await pool.query<{ n: number }>(
            "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND application_name = 'test-constraints'",
          );
          return rows[0]!.n === 1;
        }, "the claim to wait on the publisher's share lock");
        await publisher.query("ROLLBACK");
        expect((await claimer).generation).toBe(generation + 1);
        evidence.record("claim_waits_for_publication", { claimBlockedWhilePublishing: true, generationAfter: generation + 1 });
      } finally {
        publisher.release();
      }
    });
  });
});

describe("owner-level guards", () => {
  it("refuses rewriting append-only rows even as the owning migration role", async () => {
    const owner = createPool(db.migrator, { applicationName: "test-owner", max: 1 });
    try {
      const runId = await insertRun(owner);
      await owner.query("INSERT INTO app.events (run_id, event_type, entity_type, entity_id, actor) VALUES ($1, 'run.started', 'run', 'r', 'operator')", [runId]);
      const orderId = await insertOrder(owner, runId);
      await insertIntent(owner, orderId);
      const attempts: [string, string][] = [
        ["owner_event_update", "UPDATE app.events SET event_type = 'run.completed' WHERE run_id = $1"],
        ["owner_event_delete", "DELETE FROM app.events WHERE run_id = $1"],
        ["owner_quote_update", "UPDATE app.payment_intents SET amount_atomic = 1 WHERE order_id IN (SELECT id FROM app.orders WHERE run_id = $1)"],
        ["owner_order_delete", "DELETE FROM app.orders WHERE run_id = $1"],
        ["owner_run_delete", "DELETE FROM app.demo_runs WHERE id = $1"],
        ["owner_events_truncate", "TRUNCATE app.events"],
        ["owner_results_truncate", "TRUNCATE app.results"],
      ];
      for (const [label, sql] of attempts) {
        const code = await owner.query(sql, sql.startsWith("TRUNCATE") ? [] : [runId]).then(
          () => "accepted",
          error => sqlState(error) ?? "unknown",
        );
        observed[label] = code;
        expect(code).toBe(S.appendOnly);
      }
      await endRun(owner, runId);
    } finally {
      await owner.end();
    }
  });
});

describe("lab tables", () => {
  it("accepts only fixed commands, consumed once", async () => {
    await withRun("simulated", async runId => {
      const insert = (c: Db, target: string, command: string, checkpoint: string | null = null) =>
        c.query("INSERT INTO app.lab_commands (id, run_id, target, command, checkpoint) VALUES ($1, $2, $3, $4, $5) RETURNING id", [randomUUID(), runId, target, command, checkpoint]);
      expect(await refused("arbitrary_command", c => insert(c, "worker_supervisor", "rm -rf /"))).toBe("23514");
      expect(await refused("mismatched_target", c => insert(c, "api", "crash_worker"))).toBe("23514");
      expect(await refused("unknown_checkpoint", c => insert(c, "worker_supervisor", "crash_worker", "anywhere"))).toBe("23514");
      const { rows } = await insert(pool, "worker_supervisor", "crash_worker", "worker_after_claim");
      const id = (rows[0] as { id: string }).id;
      expect(await refused("second_pending_command", c => insert(c, "worker_supervisor", "crash_worker", "worker_after_claim"))).toBe("23505");
      await pool.query("UPDATE app.lab_commands SET state = 'APPLIED', applied_at = now() WHERE id = $1", [id]);
      expect(await refused("command_reapplied", c => c.query("UPDATE app.lab_commands SET state = 'PENDING', applied_at = NULL WHERE id = $1", [id]))).toBe(S.transition);
      expect(await refused("command_retargeted", c => c.query("UPDATE app.lab_commands SET command = 'restart_recover' WHERE id = $1", [id]))).toBe(S.immutable);

      const { rows: checkpoints } = await pool.query<{ id: string }>(
        "INSERT INTO app.lab_checkpoints (id, run_id, actor, name, generation) VALUES ($1, $2, 'worker', 'worker_after_claim', 1) RETURNING id",
        [randomUUID(), runId],
      );
      await pool.query("UPDATE app.lab_checkpoints SET released_at = now() WHERE id = $1", [checkpoints[0]!.id]);
      expect(await refused("checkpoint_rerelease", c => c.query("UPDATE app.lab_checkpoints SET released_at = now() + interval '1 second' WHERE id = $1", [checkpoints[0]!.id]))).toBe(S.immutable);
    });
  });

  it("stores only session token hashes that cannot be extended", async () => {
    const tokenHash = hex(32);
    await pool.query("INSERT INTO app.local_sessions (token_hash, role, expires_at) VALUES ($1, 'operator', now() + interval '1 hour')", [tokenHash]);
    expect(await refused("session_unhashed_value", c => c.query("INSERT INTO app.local_sessions (token_hash, role, expires_at) VALUES ($1, 'operator', now() + interval '1 hour')", [`f402_buyer_${hex(32)}`]))).toBe("23514");
    expect(await refused("session_extended", c => c.query("UPDATE app.local_sessions SET expires_at = expires_at + interval '1 day' WHERE token_hash = $1", [tokenHash]))).toBe(S.immutable);
    expect(await refused("session_role_change", c => c.query("UPDATE app.local_sessions SET role = 'buyer' WHERE token_hash = $1", [tokenHash]))).toBe(S.immutable);
    await pool.query("DELETE FROM app.local_sessions WHERE token_hash = $1", [tokenHash]);
  });
});
