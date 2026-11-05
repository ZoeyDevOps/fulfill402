import { randomUUID } from "node:crypto";
import type pg from "pg";
import type { CheckpointName, EventActor, SafeObject } from "@fulfill402/contracts";
import { withRunTransaction, type RunTransaction } from "./transaction.ts";

/**
 * M4 scenario controls over the 0001 lab tables (ADR-051). A control is a fixed (target, command)
 * pair, never a command line, PID or path. `lab_commands` holds one PENDING row per pair and run,
 * consumed once (PENDING -> APPLIED or CANCELLED, enforced by its trigger); `lab_checkpoints` is the
 * persisted barrier: reached once per (run, actor, name, generation) and released at most once.
 * Every accepted control and every refusal is an event in the run's commit-ordered trace.
 */
export type LabControl = "drop_response" | "duplicate_purchase" | "crash_worker" | "restart_recover";

const TARGET: Record<LabControl, "api" | "buyer" | "worker_supervisor"> = {
  drop_response: "api",
  duplicate_purchase: "buyer",
  crash_worker: "worker_supervisor",
  restart_recover: "worker_supervisor",
};

export type ControlOutcome = { accepted: true; commandId?: string } | { accepted: false; reason: string };

async function refuse(tx: RunTransaction, actor: EventActor, control: string, reason: string, extra: SafeObject = {}): Promise<ControlOutcome> {
  await tx.appendEvent({ eventType: "scenario.refused", entityType: "scenario", entityId: control, actor, data: { control, reason, ...extra } });
  return { accepted: false, reason };
}

/** Records a refusal in its own short transaction (the work that found it may have rolled back). */
export async function recordRefusal(pool: pg.Pool, runId: string, actor: EventActor, control: string, reason: string, extra: SafeObject = {}): Promise<ControlOutcome> {
  return withRunTransaction(pool, runId, tx => refuse(tx, actor, control, reason, extra));
}

/** Arms one control for an ACTIVE run. A second arm while one is PENDING is refused, not queued. */
export async function armControl(pool: pg.Pool, runId: string, control: LabControl, checkpoint: CheckpointName | null): Promise<ControlOutcome> {
  return withRunTransaction(pool, runId, async tx => {
    const run = await tx.query<{ state: string }>("SELECT state FROM app.demo_runs WHERE id = $1", [runId]);
    if (run.rows[0]?.state !== "ACTIVE") return refuse(tx, "operator", control, "run_not_active");
    const pending = await tx.query("SELECT 1 FROM app.lab_commands WHERE run_id = $1 AND target = $2 AND command = $3 AND state = 'PENDING'",
      [runId, TARGET[control], control]);
    if (pending.rowCount) return refuse(tx, "operator", control, "control_already_armed");
    const id = randomUUID();
    await tx.query("INSERT INTO app.lab_commands (id, run_id, target, command, checkpoint) VALUES ($1, $2, $3, $4, $5)",
      [id, runId, TARGET[control], control, checkpoint]);
    await tx.appendEvent({ eventType: "scenario.armed", entityType: "scenario", entityId: id, actor: "operator",
      data: { control, ...(checkpoint ? { checkpoint } : {}) } });
    return { accepted: true, commandId: id };
  });
}

/**
 * Consumes a PENDING buyer or supervisor command that has no barrier (duplicate_purchase,
 * restart_recover). Exactly one caller wins; the others are refused and recorded.
 */
export async function consumeControl(pool: pg.Pool, runId: string, control: "duplicate_purchase" | "restart_recover", actor: EventActor, data: SafeObject = {}): Promise<ControlOutcome> {
  return withRunTransaction(pool, runId, async tx => {
    const { rows } = await tx.query<{ id: string }>(
      `UPDATE app.lab_commands SET state = 'APPLIED', applied_at = clock_timestamp()
        WHERE run_id = $1 AND target = $2 AND command = $3 AND state = 'PENDING' RETURNING id`,
      [runId, TARGET[control], control]);
    if (!rows[0]) return refuse(tx, actor, control, "control_not_armed");
    await tx.appendEvent({ eventType: "scenario.applied", entityType: "scenario", entityId: rows[0].id, actor, data: { control, ...data } });
    return { accepted: true, commandId: rows[0].id };
  });
}

/** Runs that hold a PENDING command for this control, oldest first (the supervisor's poll). */
export async function pendingControls(pool: pg.Pool, control: LabControl): Promise<{ commandId: string; runId: string }[]> {
  const { rows } = await pool.query<{ id: string; run_id: string }>(
    "SELECT id, run_id FROM app.lab_commands WHERE target = $1 AND command = $2 AND state = 'PENDING' ORDER BY issued_at, id",
    [TARGET[control], control]);
  return rows.map(row => ({ commandId: row.id, runId: row.run_id }));
}

export interface BarrierPosition {
  runId: string;
  actor: "api" | "worker";
  name: CheckpointName;
  generation: number;
  /** The control whose PENDING command arms this checkpoint. */
  control: "drop_response" | "crash_worker";
  entity: { type: "order" | "attempt"; id: string };
  orderId: string;
}

/**
 * Parks at a checkpoint only when a PENDING command arms it: records the barrier as reached
 * (durable state, not a sleep) and returns its id. Unarmed, it records nothing and returns null.
 * drop_response is consumed here (the API applies it itself); crash_worker stays PENDING for the
 * supervisor, which consumes it when it kills the child.
 */
export async function reachBarrier(pool: pg.Pool, at: BarrierPosition): Promise<string | null> {
  return withRunTransaction(pool, at.runId, async tx => {
    const armed = await tx.query<{ id: string }>(
      "SELECT id FROM app.lab_commands WHERE run_id = $1 AND target = $2 AND command = $3 AND checkpoint = $4 AND state = 'PENDING' FOR UPDATE",
      [at.runId, TARGET[at.control], at.control, at.name]);
    const command = armed.rows[0];
    if (!command) return null;
    const id = randomUUID();
    const inserted = await tx.query(
      `INSERT INTO app.lab_checkpoints (id, run_id, actor, name, generation, reached_at) VALUES ($1, $2, $3, $4, $5, clock_timestamp())
       ON CONFLICT ON CONSTRAINT lab_checkpoints_once DO NOTHING`,
      [id, at.runId, at.actor, at.name, at.generation]);
    if (inserted.rowCount !== 1) {
      // A barrier is reached once per (run, actor, name, generation); a repeat is not parked again.
      await refuse(tx, at.actor, at.control, "checkpoint_already_used", { checkpoint: at.name, generation: at.generation });
      return null;
    }
    if (at.control === "drop_response") {
      await tx.query("UPDATE app.lab_commands SET state = 'APPLIED', applied_at = clock_timestamp() WHERE id = $1", [command.id]);
    }
    await tx.appendEvent({ eventType: "scenario.applied", entityType: at.entity.type, entityId: at.entity.id, correlationId: at.orderId,
      actor: at.actor, data: { control: "barrier_parked", checkpoint: at.name, generation: at.generation } });
    return id;
  });
}

export type ReleaseOutcome = { released: true } | { released: false; reason: "checkpoint_not_reached" | "checkpoint_already_released" };

/**
 * Releases the most recently reached barrier with this name, exactly once. A second release (or a
 * release after the supervisor consumed it with a kill) is refused and recorded as such.
 */
export async function releaseBarrier(pool: pg.Pool, runId: string, name: CheckpointName, by: "operator" | "timeout"): Promise<ReleaseOutcome> {
  return withRunTransaction(pool, runId, async tx => {
    const { rows } = await tx.query<{ id: string; generation: number; released_at: Date | null }>(
      "SELECT id, generation, released_at FROM app.lab_checkpoints WHERE run_id = $1 AND name = $2 ORDER BY reached_at DESC, id LIMIT 1 FOR UPDATE",
      [runId, name]);
    const barrier = rows[0];
    const actor: EventActor = by === "operator" ? "operator" : "supervisor";
    if (!barrier || barrier.released_at) {
      const reason = barrier ? "checkpoint_already_released" : "checkpoint_not_reached";
      await refuse(tx, actor, "release_checkpoint", reason, { checkpoint: name });
      return { released: false, reason };
    }
    await tx.query("UPDATE app.lab_checkpoints SET released_at = clock_timestamp() WHERE id = $1", [barrier.id]);
    await tx.appendEvent({ eventType: "scenario.applied", entityType: "scenario", entityId: barrier.id, actor,
      data: { control: "release_checkpoint", checkpoint: name, generation: barrier.generation, releasedBy: by } });
    return { released: true };
  });
}

/**
 * Waits at a reached barrier until it is released (by a control, or consumed by a kill). After
 * `timeoutMs` the barrier releases itself (recorded as `releasedBy: timeout`) so a forgotten control
 * cannot hold work for ever.
 */
export async function awaitRelease(pool: pg.Pool, runId: string, barrierId: string, name: CheckpointName, timeoutMs: number, pollMs = 50): Promise<"released" | "timeout"> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { rows } = await pool.query<{ released: boolean }>("SELECT released_at IS NOT NULL AS released FROM app.lab_checkpoints WHERE id = $1", [barrierId]);
    if (rows[0]?.released) return "released";
    if (Date.now() >= deadline) {
      const outcome = await releaseBarrier(pool, runId, name, "timeout");
      return outcome.released ? "timeout" : "released";
    }
    await new Promise(resolve => setTimeout(resolve, pollMs));
  }
}

export interface ParkedWorker {
  commandId: string;
  runId: string;
  barrierId: string;
  checkpoint: CheckpointName;
  generation: number;
  orderId: string | null;
  attemptId: string | null;
}

/** A worker barrier armed by a PENDING crash_worker command, reached after the command was issued and not yet released. */
export async function parkedForCrash(pool: pg.Pool): Promise<ParkedWorker | null> {
  const { rows } = await pool.query<{ command_id: string; run_id: string; barrier_id: string; name: CheckpointName; generation: number; order_id: string | null; attempt_id: string | null }>(
    `SELECT c.id AS command_id, c.run_id, cp.id AS barrier_id, cp.name, cp.generation, a.order_id, a.id AS attempt_id
       FROM app.lab_commands c
       JOIN app.lab_checkpoints cp ON cp.run_id = c.run_id AND cp.actor = 'worker' AND cp.name = c.checkpoint
                                  AND cp.released_at IS NULL AND cp.reached_at >= c.issued_at
       LEFT JOIN LATERAL (SELECT ja.id, ja.order_id FROM app.job_attempts ja JOIN app.orders o ON o.id = ja.order_id
                           WHERE o.run_id = c.run_id AND ja.generation = cp.generation AND ja.state IN ('CLAIMED', 'RUNNING')
                           ORDER BY ja.started_at DESC LIMIT 1) a ON true
      WHERE c.target = 'worker_supervisor' AND c.command = 'crash_worker' AND c.state = 'PENDING'
      ORDER BY cp.reached_at LIMIT 1`);
  const row = rows[0];
  return row ? { commandId: row.command_id, runId: row.run_id, barrierId: row.barrier_id, checkpoint: row.name, generation: row.generation,
    orderId: row.order_id, attemptId: row.attempt_id } : null;
}

export interface ObservedExit {
  childPid: number;
  childSequence: number;
  exitCode: number | null;
  exitSignal: string | null;
}

/**
 * After the supervisor killed the parked child and observed its actual exit: the command is
 * consumed, the barrier is released by the kill (so a later release is refused), and the exit is
 * recorded as the supervisor saw it. Nothing is said on the dead process's behalf.
 */
export async function recordCrash(pool: pg.Pool, parked: ParkedWorker, exit: ObservedExit): Promise<void> {
  await withRunTransaction(pool, parked.runId, async tx => {
    await tx.query("UPDATE app.lab_commands SET state = 'APPLIED', applied_at = clock_timestamp() WHERE id = $1 AND state = 'PENDING'", [parked.commandId]);
    await tx.query("UPDATE app.lab_checkpoints SET released_at = clock_timestamp() WHERE id = $1 AND released_at IS NULL", [parked.barrierId]);
    const data = { checkpoint: parked.checkpoint, generation: parked.generation, childPid: exit.childPid, childSequence: exit.childSequence,
      exitCode: exit.exitCode, exitSignal: exit.exitSignal };
    await tx.appendEvent({ eventType: "worker.process_exited", entityType: "worker", entityId: `child-${exit.childSequence}`,
      correlationId: parked.orderId, actor: "supervisor", data });
    await tx.appendEvent({ eventType: "scenario.applied", entityType: "scenario", entityId: parked.commandId, correlationId: parked.orderId,
      actor: "supervisor", data: { control: "crash_worker", ...data } });
  });
}

/** Cancels a PENDING command that cannot apply now (for example restart_recover while the child runs); recorded as a refusal. */
export async function cancelControl(pool: pg.Pool, runId: string, control: LabControl, actor: EventActor, reason: string): Promise<void> {
  await withRunTransaction(pool, runId, async tx => {
    await tx.query("UPDATE app.lab_commands SET state = 'CANCELLED' WHERE run_id = $1 AND target = $2 AND command = $3 AND state = 'PENDING'",
      [runId, TARGET[control], control]);
    await refuse(tx, actor, control, reason);
  });
}
