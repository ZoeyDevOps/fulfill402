import type pg from "pg";
import type { DashboardSnapshot, ProcessObservation } from "@fulfill402/contracts";

const iso = (value: Date | null): string | null => (value ? value.toISOString() : null);
const int = (value: unknown): number | null => (typeof value === "number" && Number.isSafeInteger(value) ? value : null);
const text = (value: unknown, fallback = "unknown"): string => (typeof value === "string" ? value : fallback);

/**
 * The supervisor's latest committed observation of a worker child in this run. There is no live process
 * probe: a child is "alive" only in the sense that no exit has been recorded since it was observed.
 */
function processObservation(row: { kind: string; data: Record<string, unknown>; at: Date } | undefined): ProcessObservation {
  if (!row) return { kind: "none" };
  const { data, at } = row;
  const checkpoint = text(data["checkpoint"]);
  const generation = int(data["generation"]) ?? 0;
  switch (row.kind) {
    case "worker.process_exited":
      return { kind: "exited", checkpoint, generation, childSequence: int(data["childSequence"]), exitCode: int(data["exitCode"]),
        exitSignal: typeof data["exitSignal"] === "string" ? data["exitSignal"] : null, observedAt: text(data["observedAt"], at.toISOString()) };
    case "restart_recover":
      return { kind: "restarted", childSequence: int(data["childSequence"]), at: at.toISOString() };
    case "crash_worker":
      return { kind: "kill_claimed", checkpoint, generation, childSequence: int(data["childSequence"]), at: at.toISOString() };
    case "barrier_parked":
      return { kind: "parked", checkpoint, generation, at: at.toISOString() };
    default:
      return { kind: "released", checkpoint, generation, releasedBy: text(data["releasedBy"]), at: at.toISOString() };
  }
}

/**
 * One consistent read of a run for the operator dashboard: the run (the given id, else the active run,
 * else the latest), its latest order with payment, quote, attempt and result, the derived counters and
 * the highest committed event seq — all from one REPEATABLE READ snapshot, so a stream that resumes
 * after `cursor` has no gap and no overlap with what the snapshot already reflects.
 */
export async function readDashboard(pool: pg.Pool, runId: string | null, labEnabled: boolean): Promise<DashboardSnapshot> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const one = async <T extends pg.QueryResultRow>(sql: string, values: unknown[]): Promise<T | undefined> => (await client.query<T>(sql, values)).rows[0];
    const run = await one<{ id: string; payment_mode: "simulated" | "base-sepolia"; state: "ACTIVE" | "COMPLETED" | "ABANDONED"; started_at: Date }>(
      `SELECT id, payment_mode, state, started_at FROM app.demo_runs WHERE ($1::uuid IS NULL OR id = $1::uuid)
        ORDER BY (state = 'ACTIVE') DESC, started_at DESC, id LIMIT 1`, [runId]);
    if (!run) {
      await client.query("COMMIT");
      return { run: null, cursor: 0, order: null, payment: null, quote: null, worker: { latestAttempt: null, process: { kind: "none" } },
        result: null, counters: null, lab: labEnabled ? { pending: [], dropUsed: false, parkedWorkerBarrier: null } : null };
    }
    const cursor = await one<{ seq: string }>("SELECT coalesce(max(seq), 0) AS seq FROM app.events WHERE run_id = $1", [run.id]);
    const order = await one<{
      id: string; key_suffix: string; input_hash: string; state: string; current_generation: number;
      payment_state: NonNullable<DashboardSnapshot["payment"]>["state"] | null; payment_mode: "simulated" | "base-sepolia" | null;
      receipt_suffix: string | null; confirmed_at: Date | null; error_code: string | null;
      amount_atomic: string | null; network: string | null; asset: string | null;
      result_generation: number | null; sha256: string | null; byte_length: number | null; result_at: Date | null;
      response_hold: "none" | "held" | "released" | "dropped";
    }>(
      `SELECT o.id, right(o.idempotency_key, 4) AS key_suffix, o.input_hash, o.state, o.current_generation,
              p.state AS payment_state, p.mode AS payment_mode, right(p.simulated_receipt_id, 6) AS receipt_suffix, p.confirmed_at, p.error_code,
              i.amount_atomic::text AS amount_atomic, i.network, i.asset,
              r.generation AS result_generation, r.sha256, r.byte_length, r.created_at AS result_at,
              coalesce((SELECT CASE
                  WHEN EXISTS (SELECT 1 FROM app.events d WHERE d.run_id = o.run_id AND d.event_type = 'scenario.applied' AND d.entity_id = h.entity_id
                                AND d.safe_payload->>'control' = 'drop_response' AND d.safe_payload->>'outcome' = 'response_dropped') THEN 'dropped'
                  WHEN EXISTS (SELECT 1 FROM app.events r WHERE r.run_id = o.run_id AND r.event_type = 'scenario.applied' AND r.entity_id = h.entity_id
                                AND r.safe_payload->>'control' = 'release_checkpoint') THEN 'released'
                  ELSE 'held' END
                 FROM app.events h WHERE h.run_id = o.run_id AND h.correlation_id = o.id::text AND h.event_type = 'scenario.applied'
                  AND h.safe_payload->>'control' = 'barrier_parked' AND h.safe_payload->>'checkpoint' = 'after_admission_commit_before_http_response'
                ORDER BY h.seq DESC LIMIT 1), 'none') AS response_hold
         FROM app.orders o
         LEFT JOIN app.payments p ON p.order_id = o.id
         LEFT JOIN app.payment_intents i ON i.order_id = o.id
         LEFT JOIN app.results r ON r.order_id = o.id
        WHERE o.run_id = $1 ORDER BY o.created_at DESC, o.id LIMIT 1`, [run.id]);
    const attempt = order ? await one<{ generation: number; state: string; checkpoint: string | null; started_at: Date; finished_at: Date | null }>(
      "SELECT generation, state, checkpoint, started_at, finished_at FROM app.job_attempts WHERE order_id = $1 ORDER BY generation DESC LIMIT 1", [order.id]) : undefined;
    const counters = await one<{ orders: number; bound: number; settled: number; attempts: number; published: number }>(
      `SELECT (SELECT count(*)::int FROM app.orders WHERE run_id = $1) AS orders,
              (SELECT count(*)::int FROM app.payments p JOIN app.orders o ON o.id = p.order_id WHERE o.run_id = $1) AS bound,
              (SELECT count(*)::int FROM app.payments p JOIN app.orders o ON o.id = p.order_id WHERE o.run_id = $1 AND p.state = 'SETTLED') AS settled,
              (SELECT count(*)::int FROM app.job_attempts a JOIN app.orders o ON o.id = a.order_id WHERE o.run_id = $1) AS attempts,
              (SELECT count(*)::int FROM app.results r JOIN app.orders o ON o.id = r.order_id WHERE o.run_id = $1) AS published`, [run.id]);
    const observed = await one<{ kind: string; data: Record<string, unknown>; at: Date }>(
      `SELECT CASE WHEN event_type = 'worker.process_exited' THEN event_type ELSE safe_payload->>'control' END AS kind,
              safe_payload AS data, occurred_at AS at
         FROM app.events
        WHERE run_id = $1 AND (event_type = 'worker.process_exited'
           OR (event_type = 'scenario.applied' AND actor = 'supervisor' AND safe_payload->>'control' IN ('restart_recover', 'crash_worker'))
           OR (event_type = 'scenario.applied' AND actor = 'worker' AND safe_payload->>'control' = 'barrier_parked')
           OR (event_type = 'scenario.applied' AND safe_payload->>'control' = 'release_checkpoint'
               AND safe_payload->>'checkpoint' IN ('worker_after_claim', 'worker_before_result_commit')))
        ORDER BY seq DESC LIMIT 1`, [run.id]);
    let lab: DashboardSnapshot["lab"] = null;
    if (labEnabled) {
      const pending = await client.query<{ command: string; checkpoint: string | null }>(
        "SELECT command, checkpoint FROM app.lab_commands WHERE run_id = $1 AND state = 'PENDING' ORDER BY issued_at, id", [run.id]);
      const drop = await one<{ used: boolean }>(
        "SELECT EXISTS (SELECT 1 FROM app.lab_checkpoints WHERE run_id = $1 AND actor = 'api' AND name = 'after_admission_commit_before_http_response') AS used", [run.id]);
      const parked = await one<{ name: string; generation: number }>(
        "SELECT name, generation FROM app.lab_checkpoints WHERE run_id = $1 AND actor = 'worker' AND released_at IS NULL ORDER BY reached_at DESC, id LIMIT 1", [run.id]);
      lab = { pending: pending.rows, dropUsed: drop?.used ?? false, parkedWorkerBarrier: parked ?? null };
    }
    await client.query("COMMIT");
    return {
      run: { runId: run.id, paymentMode: run.payment_mode, state: run.state, startedAt: run.started_at.toISOString() },
      cursor: Number(cursor?.seq ?? 0),
      order: order ? { orderId: order.id, keySuffix: order.key_suffix, inputHash: order.input_hash, state: order.state,
        currentGeneration: order.current_generation, responseHold: order.response_hold } : null,
      payment: order?.payment_state && order.payment_mode ? { state: order.payment_state, mode: order.payment_mode,
        simulatedReceiptSuffix: order.receipt_suffix, confirmedAt: iso(order.confirmed_at), errorCode: order.error_code } : null,
      quote: order?.amount_atomic && order.network && order.asset ? { amountAtomic: order.amount_atomic, network: order.network, asset: order.asset } : null,
      worker: {
        latestAttempt: attempt ? { generation: attempt.generation, state: attempt.state, checkpoint: attempt.checkpoint,
          startedAt: attempt.started_at.toISOString(), finishedAt: iso(attempt.finished_at) } : null,
        process: processObservation(observed),
      },
      result: order?.sha256 && order.result_generation !== null && order.byte_length !== null && order.result_at
        ? { orderId: order.id, generation: order.result_generation, sha256: order.sha256, byteLength: order.byte_length, publishedAt: order.result_at.toISOString() } : null,
      counters: counters ? { logicalOrders: counters.orders, authorizationsCreated: null, authorizationsBound: counters.bound,
        creditedSettlements: counters.settled, attempts: counters.attempts, publishedResults: counters.published } : null,
      lab,
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
