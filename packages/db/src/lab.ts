import { randomUUID } from "node:crypto";
import type pg from "pg";
import type { CheckpointName, EventActor, EventReason, SafeObject } from "@fulfill402/contracts";
import { withRunTransaction, type RunTransaction } from "./transaction.ts";

/**
 * M4 scenario controls over the 0001 lab tables (ADR-051). A control is a fixed (target, command)
 * pair, never a command line, PID or path. `lab_commands` holds one PENDING row per pair and run,
 * consumed once (PENDING -> APPLIED or CANCELLED, enforced by its trigger); `lab_checkpoints` is the
 * persisted barrier: reached once per (run, actor, name, generation) and released at most once.
 * Every accepted control and every refusal is an event in the run's commit-ordered trace. A command
 * that can no longer apply (its barrier was released, timed out, already used, or became obsolete)
 * is CANCELLED with a recorded reason; none is left PENDING for ever.
 */
export type LabControl = "purchase" | "drop_response" | "duplicate_purchase" | "crash_worker" | "restart_recover";

const TARGET: Record<LabControl, "api" | "buyer" | "worker_supervisor"> = {
  purchase: "buyer",
  drop_response: "api",
  duplicate_purchase: "buyer",
  crash_worker: "worker_supervisor",
  restart_recover: "worker_supervisor",
};

export type ControlOutcome = { accepted: true; commandId?: string } | { accepted: false; reason: EventReason };

async function refuse(tx: RunTransaction, actor: EventActor, control: string, reason: EventReason, extra: SafeObject = {}): Promise<ControlOutcome> {
  await tx.appendEvent({ eventType: "scenario.refused", entityType: "scenario", entityId: control, actor, data: { control, reason, ...extra } });
  return { accepted: false, reason };
}

/** Cancels the PENDING command for a control inside the caller's transaction and records why. */
async function cancelPending(tx: RunTransaction, control: LabControl, actor: EventActor, reason: EventReason, checkpoint?: CheckpointName, extra: SafeObject = {}): Promise<void> {
  const cancelled = await tx.query(
    `UPDATE app.lab_commands SET state = 'CANCELLED'
      WHERE run_id = $1 AND target = $2 AND command = $3 AND state = 'PENDING' AND ($4::text IS NULL OR checkpoint = $4)`,
    [tx.runId, TARGET[control], control, checkpoint ?? null]);
  if (cancelled.rowCount) await refuse(tx, actor, control, reason, { ...(checkpoint ? { checkpoint } : {}), ...extra });
}

/** Arms one control for an ACTIVE run. A second arm while one is PENDING, or an arm of an already-spent barrier, is refused, not queued. */
export async function armControl(pool: pg.Pool, runId: string, control: LabControl, checkpoint: CheckpointName | null): Promise<ControlOutcome> {
  return withRunTransaction(pool, runId, async tx => {
    const run = await tx.query<{ state: string }>("SELECT state FROM app.demo_runs WHERE id = $1", [runId]);
    if (run.rows[0]?.state !== "ACTIVE") return refuse(tx, "operator", control, "run_not_active");
    const pending = await tx.query("SELECT 1 FROM app.lab_commands WHERE run_id = $1 AND target = $2 AND command = $3 AND state = 'PENDING'",
      [runId, TARGET[control], control]);
    if (pending.rowCount) return refuse(tx, "operator", control, "control_already_armed");
    // M5 (ADR-061): one purchase instruction per run, only before the run has an order. A run with an
    // order is recovered by the buyer from its journal, never bought again.
    if (control === "purchase") {
      const ordered = await tx.query("SELECT 1 FROM app.orders WHERE run_id = $1", [runId]);
      if (ordered.rowCount) return refuse(tx, "operator", control, "order_exists");
    }
    // The API barrier's key is (run, api, name, 0): once reached it can never be reached again.
    if (control === "drop_response") {
      const used = await tx.query("SELECT 1 FROM app.lab_checkpoints WHERE run_id = $1 AND actor = 'api' AND name = $2", [runId, checkpoint]);
      if (used.rowCount) return refuse(tx, "operator", control, "checkpoint_already_used", { checkpoint: checkpoint! });
    }
    const id = randomUUID();
    await tx.query("INSERT INTO app.lab_commands (id, run_id, target, command, checkpoint) VALUES ($1, $2, $3, $4, $5)",
      [id, runId, TARGET[control], control, checkpoint]);
    await tx.appendEvent({ eventType: "scenario.armed", entityType: "scenario", entityId: id, actor: "operator",
      data: { control, ...(checkpoint ? { checkpoint } : {}) } });
    return { accepted: true, commandId: id };
  });
}

/**
 * Consumes a PENDING command that has no barrier (duplicate_purchase by the operator,
 * restart_recover by the supervisor). Exactly one caller wins; the others are refused and recorded.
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

export interface BuyerInstruction {
  commandId: string;
  /** F2: the buyer must send its one journaled authorization twice, at the same time. */
  duplicate: boolean;
}

/**
 * The PENDING buyer instruction for this run, if any (M5, ADR-061; review round 2, findings 1 and 2).
 * `duplicate_purchase` is returned too, so arming F2 actually reaches the buyer instead of sitting PENDING
 * while the buyer makes an ordinary purchase.
 */
export async function pendingBuyerInstruction(pool: pg.Pool, runId: string): Promise<BuyerInstruction | null> {
  const { rows } = await pool.query<{ id: string; command: string }>(
    `SELECT id, command FROM app.lab_commands
      WHERE run_id = $1 AND target = 'buyer' AND state = 'PENDING'
        AND command IN ('purchase', 'duplicate_purchase')
      ORDER BY issued_at, id LIMIT 1`, [runId]);
  const row = rows[0];
  return row ? { commandId: row.id, duplicate: row.command === "duplicate_purchase" } : null;
}

/**
 * Consumes exactly the instruction the buyer says it followed, once its purchase reached a terminal state.
 * Intent creation must not consume it: an outage between the unpaid order and the payment would otherwise
 * erase the instruction with the order still open and re-arming refused as `order_exists`
 * (review round 2, findings 1 and 2). An unknown or already-consumed command writes nothing.
 */
export async function applyPurchaseInstruction(pool: pg.Pool, runId: string, orderId: string,
    commandId: string): Promise<boolean> {
  return withRunTransaction(pool, runId, async tx => {
    const { rows } = await tx.query<{ id: string; command: string }>(
      `UPDATE app.lab_commands SET state = 'APPLIED', applied_at = clock_timestamp()
        WHERE id = $1 AND run_id = $2 AND target = 'buyer' AND state = 'PENDING'
          AND command IN ('purchase', 'duplicate_purchase')
        RETURNING id, command`, [commandId, runId]);
    if (!rows[0]) return false;
    await tx.appendEvent({ eventType: "scenario.applied", entityType: "scenario", entityId: rows[0].id,
      correlationId: orderId, actor: "api", data: { control: rows[0].command } });
    return true;
  });
}

/** Runs that hold a PENDING command for this control, oldest first (the supervisor's poll). */
export async function pendingControls(pool: pg.Pool, control: LabControl): Promise<{ commandId: string; runId: string }[]> {
  const { rows } = await pool.query<{ id: string; run_id: string }>(
    "SELECT id, run_id FROM app.lab_commands WHERE target = $1 AND command = $2 AND state = 'PENDING' ORDER BY issued_at, id",
    [TARGET[control], control]);
  return rows.map(row => ({ commandId: row.id, runId: row.run_id }));
}

/** Cancels a PENDING command that cannot apply now (for example restart_recover while the child runs); recorded as a refusal. */
export async function cancelControl(pool: pg.Pool, runId: string, control: LabControl, actor: EventActor, reason: EventReason): Promise<void> {
  await withRunTransaction(pool, runId, tx => cancelPending(tx, control, actor, reason));
}

export interface BarrierPosition {
  runId: string;
  actor: "api" | "worker";
  name: CheckpointName;
  generation: number;
  /** The control whose PENDING command arms this checkpoint. */
  control: "drop_response" | "crash_worker";
  orderId: string;
  /** Worker barriers: the parking child's incarnation, persisted with the barrier (ADR-053). */
  owner?: string;
}

/**
 * Parks at a checkpoint only when a PENDING command arms it: records the barrier as reached
 * (durable state, not a sleep) and returns its id. Unarmed, it records nothing and returns null.
 * The barrier's `scenario.applied` event (entity = barrier id) is written in the same transaction
 * and carries the generation, the order (correlation) and, for a worker, the owning child.
 * drop_response is consumed here (the API applies it itself); crash_worker stays PENDING for the
 * supervisor. A checkpoint key already used cancels the command instead of stranding it.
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
      await cancelPending(tx, at.control, at.actor, "checkpoint_already_used", at.name, { generation: at.generation });
      return null;
    }
    if (at.control === "drop_response") {
      await tx.query("UPDATE app.lab_commands SET state = 'APPLIED', applied_at = clock_timestamp() WHERE id = $1", [command.id]);
    }
    await tx.appendEvent({ eventType: "scenario.applied", entityType: "scenario", entityId: id, correlationId: at.orderId, actor: at.actor,
      data: { control: "barrier_parked", checkpoint: at.name, generation: at.generation, ...(at.owner ? { owner: at.owner } : {}) } });
    return id;
  });
}

export type ReleaseOutcome =
  | { released: true }
  | { released: false; reason: "checkpoint_not_reached" | "checkpoint_already_released" | "checkpoint_claimed_by_kill" };

/**
 * Releases the most recently reached barrier with this name, exactly once. A second release, or a
 * release of a barrier the supervisor has claimed for a kill, is refused and recorded. Releasing a
 * worker barrier (by the operator or by its timeout) disarms its crash_worker command, which is
 * cancelled with the reason recorded.
 */
export async function releaseBarrier(pool: pg.Pool, runId: string, name: CheckpointName, by: "operator" | "timeout"): Promise<ReleaseOutcome> {
  return withRunTransaction(pool, runId, async tx => {
    const { rows } = await tx.query<{ id: string; actor: string; generation: number; released_at: Date | null; claimed: boolean }>(
      `SELECT cp.id, cp.actor, cp.generation, cp.released_at,
              EXISTS (SELECT 1 FROM app.lab_commands c WHERE c.run_id = cp.run_id AND c.command = 'crash_worker' AND c.checkpoint = cp.name
                         AND c.state = 'APPLIED' AND c.applied_at >= cp.reached_at) AS claimed
         FROM app.lab_checkpoints cp WHERE cp.run_id = $1 AND cp.name = $2 ORDER BY cp.reached_at DESC, cp.id LIMIT 1 FOR UPDATE OF cp`,
      [runId, name]);
    const barrier = rows[0];
    const actor: EventActor = by === "operator" ? "operator" : barrier?.actor === "api" ? "api" : "worker";
    const reason = !barrier ? "checkpoint_not_reached" : barrier.released_at ? "checkpoint_already_released"
      : barrier.actor === "worker" && barrier.claimed ? "checkpoint_claimed_by_kill" : undefined;
    if (reason) {
      await refuse(tx, actor, "release_checkpoint", reason, { checkpoint: name });
      return { released: false, reason };
    }
    await tx.query("UPDATE app.lab_checkpoints SET released_at = clock_timestamp() WHERE id = $1", [barrier!.id]);
    await tx.appendEvent({ eventType: "scenario.applied", entityType: "scenario", entityId: barrier!.id, actor,
      data: { control: "release_checkpoint", checkpoint: name, generation: barrier!.generation, releasedBy: by } });
    if (barrier!.actor === "worker") {
      await cancelPending(tx, "crash_worker", actor, by === "timeout" ? "barrier_timeout" : "barrier_released", name, { generation: barrier!.generation });
    }
    return { released: true };
  });
}

/**
 * Waits at a reached barrier until it is released. After `timeoutMs` the barrier releases itself
 * (recorded as `releasedBy: timeout`) so a forgotten control cannot hold work for ever. A barrier
 * the supervisor has claimed for a kill is not released: the child keeps waiting for the kill (and
 * exits on its own if the supervisor disconnects).
 */
export async function awaitRelease(pool: pg.Pool, runId: string, barrierId: string, name: CheckpointName, timeoutMs: number, pollMs = 50): Promise<"released" | "timeout"> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { rows } = await pool.query<{ released: boolean }>("SELECT released_at IS NOT NULL AS released FROM app.lab_checkpoints WHERE id = $1", [barrierId]);
    if (rows[0]?.released) return "released";
    if (Date.now() >= deadline) {
      const outcome = await releaseBarrier(pool, runId, name, "timeout");
      if (outcome.released) return "timeout";
      if (outcome.reason !== "checkpoint_claimed_by_kill") return "released";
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
  /** The incarnation of the child that recorded the barrier; null for a barrier without one. */
  owner: string | null;
}

/** Unreleased worker barriers armed by a PENDING crash_worker command, with their persisted owner, oldest first. */
export async function parkedWorkers(pool: pg.Pool): Promise<ParkedWorker[]> {
  const { rows } = await pool.query<{ command_id: string; run_id: string; barrier_id: string; name: CheckpointName; generation: number; order_id: string | null; owner: string | null }>(
    `SELECT c.id AS command_id, c.run_id, cp.id AS barrier_id, cp.name, cp.generation, e.correlation_id AS order_id, e.safe_payload->>'owner' AS owner
       FROM app.lab_commands c
       JOIN app.lab_checkpoints cp ON cp.run_id = c.run_id AND cp.actor = 'worker' AND cp.name = c.checkpoint
                                  AND cp.released_at IS NULL AND cp.reached_at >= c.issued_at
       LEFT JOIN app.events e ON e.run_id = cp.run_id AND e.event_type = 'scenario.applied' AND e.entity_type = 'scenario'
                             AND e.entity_id = cp.id::text AND e.safe_payload->>'control' = 'barrier_parked'
      WHERE c.target = 'worker_supervisor' AND c.command = 'crash_worker' AND c.state = 'PENDING'
      ORDER BY cp.reached_at, cp.id`);
  return rows.map(row => ({ commandId: row.command_id, runId: row.run_id, barrierId: row.barrier_id, checkpoint: row.name,
    generation: row.generation, orderId: row.order_id, owner: row.owner }));
}

/**
 * Releases every unreleased worker barrier not owned by `currentOwner` (all of them when null, as
 * at supervisor startup before any child exists) and cancels the crash_worker commands that armed
 * them. Such a barrier belongs to a child that no longer runs; it must never cause another child
 * to be killed. Returns how many were retired.
 */
export async function retireObsoleteBarriers(pool: pg.Pool, currentOwner: string | null): Promise<number> {
  const { rows } = await pool.query<{ id: string; run_id: string; name: CheckpointName; generation: number; owner: string | null }>(
    `SELECT cp.id, cp.run_id, cp.name, cp.generation, e.safe_payload->>'owner' AS owner
       FROM app.lab_checkpoints cp
       LEFT JOIN app.events e ON e.run_id = cp.run_id AND e.event_type = 'scenario.applied' AND e.entity_type = 'scenario'
                             AND e.entity_id = cp.id::text AND e.safe_payload->>'control' = 'barrier_parked'
      WHERE cp.actor = 'worker' AND cp.released_at IS NULL`);
  let retired = 0;
  for (const barrier of rows) {
    if (currentOwner !== null && barrier.owner === currentOwner) continue;
    await withRunTransaction(pool, barrier.run_id, async tx => {
      const released = await tx.query("UPDATE app.lab_checkpoints SET released_at = clock_timestamp() WHERE id = $1 AND released_at IS NULL", [barrier.id]);
      if (released.rowCount !== 1) return;
      retired += 1;
      await tx.appendEvent({ eventType: "scenario.refused", entityType: "scenario", entityId: barrier.id, actor: "supervisor",
        data: { control: "release_checkpoint", reason: "barrier_obsolete", checkpoint: barrier.name, generation: barrier.generation } });
      await cancelPending(tx, "crash_worker", "supervisor", "barrier_obsolete", barrier.name, { generation: barrier.generation });
    });
  }
  return retired;
}

/**
 * Step 1 of a kill, before the signal: consumes the crash_worker command while its barrier is still
 * reached and unreleased. The barrier stays unreleased (so the parked child keeps waiting) but can
 * no longer be released by a control. False when the command or barrier changed meanwhile.
 */
export async function claimKill(pool: pg.Pool, parked: ParkedWorker, child: { childPid: number; childSequence: number; owner: string }): Promise<boolean> {
  return withRunTransaction(pool, parked.runId, async tx => {
    const barrier = await tx.query("SELECT 1 FROM app.lab_checkpoints WHERE id = $1 AND released_at IS NULL FOR UPDATE", [parked.barrierId]);
    if (!barrier.rowCount) return false;
    const applied = await tx.query(
      "UPDATE app.lab_commands SET state = 'APPLIED', applied_at = clock_timestamp() WHERE id = $1 AND state = 'PENDING'", [parked.commandId]);
    if (applied.rowCount !== 1) return false;
    await tx.appendEvent({ eventType: "scenario.applied", entityType: "scenario", entityId: parked.commandId, correlationId: parked.orderId, actor: "supervisor",
      data: { control: "crash_worker", checkpoint: parked.checkpoint, generation: parked.generation, childPid: child.childPid,
        childSequence: child.childSequence, owner: child.owner } });
    return true;
  });
}

export interface ObservedExit {
  childPid: number;
  childSequence: number;
  /** The killed child's incarnation: one exit record per incarnation. */
  owner: string;
  exitCode: number | null;
  exitSignal: string | null;
  /**
   * When the supervisor *observed* the exit, ISO 8601, captured before any database work. Recovery is
   * measured from this instant: a row timestamp would silently exclude a slow or retried insert and let
   * a scenario pass a bound it actually exceeded.
   */
  observedAt: string;
}

/**
 * Whether a control already committed its effect. Used when a claim's commit acknowledgement is lost:
 * APPLIED means the kill happened in the database and must still be carried out, not abandoned.
 */
export async function controlApplied(pool: pg.Pool, commandId: string): Promise<boolean> {
  const { rows } = await pool.query<{ state: string }>("SELECT state FROM app.lab_commands WHERE id = $1", [commandId]);
  return rows[0]?.state === "APPLIED";
}

/**
 * Step 2, after the supervisor observed the actual exit: records it and releases the barrier by the
 * kill (so a later release is refused). Idempotent per incarnation, so a supervisor whose first
 * attempt failed (or whose commit acknowledgement was lost) can retry it safely. Nothing is said on
 * the dead process's behalf.
 */
export async function recordExit(pool: pg.Pool, parked: ParkedWorker, exit: ObservedExit): Promise<void> {
  await withRunTransaction(pool, parked.runId, async tx => {
    const recorded = await tx.query("SELECT 1 FROM app.events WHERE run_id = $1 AND event_type = 'worker.process_exited' AND entity_id = $2",
      [parked.runId, exit.owner]);
    if (recorded.rowCount) return;
    await tx.query("UPDATE app.lab_checkpoints SET released_at = clock_timestamp() WHERE id = $1 AND released_at IS NULL", [parked.barrierId]);
    await tx.appendEvent({ eventType: "worker.process_exited", entityType: "worker", entityId: exit.owner, correlationId: parked.orderId, actor: "supervisor",
      data: { checkpoint: parked.checkpoint, generation: parked.generation, childPid: exit.childPid, childSequence: exit.childSequence,
        exitCode: exit.exitCode, exitSignal: exit.exitSignal, observedAt: exit.observedAt } });
  });
}
