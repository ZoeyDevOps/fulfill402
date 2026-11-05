import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { DATASET_SHA256 } from "@fulfill402/contracts";
import { armControl, claimKill, createPool, createRun, reachBarrier, recordExit } from "@fulfill402/db";
import { createMigratedTestDatabase, waitFor, type TestDatabase } from "@fulfill402/db/testing";
import { LabSupervisor, type SupervisedChild } from "../../src/lab-supervisor.ts";

/** M4 review round 1: the supervisor's crash control against real processes and a real database. */
const databases: TestDatabase[] = [];
const pools: ReturnType<typeof createPool>[] = [];
const children: SupervisedChild[] = [];

afterAll(async () => {
  for (const child of children) if (alive(child)) child.process.kill("SIGKILL");
  for (const pool of pools) await pool.end();
  for (const db of databases) await db.drop();
});

function alive(child: SupervisedChild): boolean {
  return child.process.exitCode === null && child.process.signalCode === null;
}

/** A real, idle child process standing in for the worker child. */
function start(owner: string, sequence = 1): SupervisedChild {
  const child = { process: spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" }), sequence, owner };
  children.push(child);
  return child;
}

async function lab() {
  const db = await createMigratedTestDatabase();
  databases.push(db);
  const pool = createPool(db.runtime, { applicationName: "m4-lab-supervisor", max: 4 });
  pools.push(pool);
  const run = await createRun(pool, { paymentMode: "simulated", fixtureHash: DATASET_SHA256 });
  const park = (owner: string) => reachBarrier(pool, { runId: run.runId, actor: "worker", name: "worker_after_claim", generation: 1,
    control: "crash_worker", orderId: randomUUID(), owner });
  const snapshot = async () => (await pool.query<{ commands: string[]; released: boolean; exits: { childPid: number; exitSignal: string | null; exitCode: number | null }[]; refusals: string[] | null }>(
    `SELECT (SELECT array_agg(command || ':' || state ORDER BY issued_at, id) FROM app.lab_commands WHERE run_id = $1) AS commands,
            (SELECT bool_and(released_at IS NOT NULL) FROM app.lab_checkpoints WHERE run_id = $1) AS released,
            (SELECT coalesce(json_agg(safe_payload ORDER BY seq), '[]') FROM app.events WHERE run_id = $1 AND event_type = 'worker.process_exited') AS exits,
            (SELECT array_agg(safe_payload->>'reason' ORDER BY seq) FROM app.events WHERE run_id = $1 AND event_type = 'scenario.refused') AS refusals`,
    [run.runId])).rows[0]!;
  return { pool, runId: run.runId, park, snapshot };
}

describe("M4 supervisor crash control", () => {
  it("never kills a child for a barrier another child recorded; it retires the barrier and its command", async () => {
    const { pool, runId, park, snapshot } = await lab();
    expect((await armControl(pool, runId, "crash_worker", "worker_after_claim")).accepted).toBe(true);
    expect(await park("wretained0000-1")).not.toBeNull();
    const fresh = start("wfresh0000000-1");
    const supervisor = new LabSupervisor({ pool, current: () => fresh, startChild: () => Promise.reject(new Error("no restart expected")) });
    await supervisor.pass();
    expect(alive(fresh)).toBe(true);
    expect(await snapshot()).toEqual({ commands: ["crash_worker:CANCELLED"], released: true, exits: [], refusals: ["barrier_obsolete", "barrier_obsolete"] });
    // The control is usable again, and a barrier the current child records is the one that kills it.
    expect((await armControl(pool, runId, "crash_worker", "worker_after_claim")).accepted).toBe(true);
  });

  it("retires every retained worker barrier at startup, before any child exists", async () => {
    const { pool, runId, park, snapshot } = await lab();
    await armControl(pool, runId, "crash_worker", "worker_after_claim");
    await park("wpreviousboot-3");
    const supervisor = new LabSupervisor({ pool, current: () => undefined, startChild: () => Promise.reject(new Error("unused")) });
    expect(await supervisor.reconcileStartup()).toBe(1);
    expect(await snapshot()).toMatchObject({ commands: ["crash_worker:CANCELLED"], released: true, exits: [] });
  });

  it("still kills the child when the claim committed but its acknowledgement was lost", async () => {
    const { pool, runId, park, snapshot } = await lab();
    const target = start("wlostack00000-1");
    await armControl(pool, runId, "crash_worker", "worker_after_claim");
    await park(target.owner);
    let claims = 0;
    const supervisor = new LabSupervisor({
      pool,
      current: () => target,
      startChild: () => Promise.reject(new Error("no restart expected")),
      // Commit the claim, then fail the way a dropped connection does: the caller never learns it applied.
      claimKill: async (...args) => { claims += 1; await claimKill(...args); throw new Error("injected lost acknowledgement"); },
    });
    await supervisor.pass();
    // The injected claim must actually be the one used, or this test proves nothing.
    expect(claims).toBe(1);
    const state = await snapshot();
    expect(state.commands).toEqual(["crash_worker:APPLIED"]);
    expect(state.released).toBe(true);
    expect(state.exits).toHaveLength(1);
    expect(alive(target)).toBe(false);
  });

  it("records the instant the exit was observed, not when the row was written", async () => {
    const { pool, runId, park } = await lab();
    const target = start("wobserved000-1");
    await armControl(pool, runId, "crash_worker", "worker_after_claim");
    await park(target.owner);
    const supervisor = new LabSupervisor({
      pool,
      current: () => target,
      startChild: () => Promise.reject(new Error("no restart expected")),
      // A slow or retried insert must not move the measured start of recovery.
      recordExit: async (...args) => { await new Promise(resolve => setTimeout(resolve, 350)); return recordExit(...args); },
    });
    await supervisor.pass();
    const { rows } = await pool.query<{ observed_at: Date; occurred_at: Date; payload: string }>(
      `SELECT (safe_payload->>'observedAt')::timestamptz AS observed_at, occurred_at, safe_payload::text AS payload
         FROM app.events WHERE run_id = $1 AND event_type = 'worker.process_exited'`, [runId]);
    expect(rows).toHaveLength(1);
    const lag = rows[0]!.occurred_at.getTime() - rows[0]!.observed_at.getTime();
    expect(lag).toBeGreaterThanOrEqual(300);
    expect(rows[0]!.payload).toContain("observedAt");
  });

  it("keeps an exit whose record failed, and records it before applying any other command", async () => {
    const { pool, runId, park, snapshot } = await lab();
    let current = start("wtarget000000-1");
    const target = current;
    await armControl(pool, runId, "crash_worker", "worker_after_claim");
    await park(target.owner);
    await armControl(pool, runId, "restart_recover", null);
    let failures = 1;
    let starts = 0;
    const supervisor = new LabSupervisor({
      pool,
      current: () => current,
      startChild: async () => { starts += 1; current = start("wtarget000000-2", 2); return current; },
      recordExit: async (...args) => {
        if (failures-- > 0) throw new Error("injected database write failure");
        return recordExit(...args);
      },
    });
    // The kill happens; its record fails; the restart is not applied while the exit is unrecorded.
    await expect(supervisor.pass()).rejects.toThrow("injected database write failure");
    await waitFor(async () => !alive(target), "the killed child to exit");
    expect(supervisor.killedByControl(target.process)).toBe(true);
    expect(supervisor.unrecordedExit).toMatchObject({ childPid: target.process.pid, owner: target.owner });
    expect(await snapshot()).toMatchObject({ commands: ["crash_worker:APPLIED", "restart_recover:PENDING"], released: false, exits: [] });
    expect(starts).toBe(0);

    await supervisor.pass();
    const recorded = await snapshot();
    expect(recorded).toMatchObject({ commands: ["crash_worker:APPLIED", "restart_recover:APPLIED"], released: true });
    expect(recorded.exits).toHaveLength(1);
    expect(recorded.exits[0]).toMatchObject({ childPid: target.process.pid, childSequence: 1, generation: 1, checkpoint: "worker_after_claim" });
    expect(recorded.exits[0]!.exitSignal !== null || recorded.exits[0]!.exitCode !== 0).toBe(true);
    expect(supervisor.unrecordedExit).toBeUndefined();
    expect(starts).toBe(1);

    await supervisor.pass();
    expect((await snapshot()).exits).toHaveLength(1);
    expect(alive(current)).toBe(true);
  });
});
