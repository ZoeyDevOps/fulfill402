import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { armControl, awaitRelease, claimKill, createPool, createRun, parkedWorkers, reachBarrier, recordExit, releaseBarrier } from "../../src/index.ts";
import { createMigratedTestDatabase, type TestDatabase } from "../../src/testing.ts";
import { FIXTURE_HASH } from "./rows.ts";

/** M4 review round 1: no accepted lab command is left PENDING for ever, and a spent barrier is never re-armed. */
let db: TestDatabase;
let pool: ReturnType<typeof createPool>;
let runId: string;

beforeAll(async () => {
  db = await createMigratedTestDatabase();
  pool = createPool(db.runtime, { applicationName: "m4-lab", max: 4 });
  runId = (await createRun(pool, { paymentMode: "simulated", fixtureHash: FIXTURE_HASH })).runId;
});

afterAll(async () => {
  await pool.end();
  await db.drop();
});

const commands = async () => (await pool.query<{ command: string; state: string }>(
  "SELECT command, state FROM app.lab_commands WHERE run_id = $1 ORDER BY issued_at, id", [runId])).rows.map(row => `${row.command}:${row.state}`);
const refusals = async () => (await pool.query<{ reason: string }>(
  "SELECT safe_payload->>'reason' AS reason FROM app.events WHERE run_id = $1 AND event_type = 'scenario.refused' ORDER BY seq", [runId])).rows.map(row => row.reason);
const parkWorker = (generation: number, owner = "wchild0000000-1") => reachBarrier(pool, { runId, actor: "worker", name: "worker_after_claim",
  generation, control: "crash_worker", orderId: randomUUID(), owner });

describe("M4 lab command lifecycle", () => {
  it("refuses to re-arm a response drop whose barrier was already used", async () => {
    expect((await armControl(pool, runId, "drop_response", "after_admission_commit_before_http_response")).accepted).toBe(true);
    expect(await reachBarrier(pool, { runId, actor: "api", name: "after_admission_commit_before_http_response", generation: 0,
      control: "drop_response", orderId: randomUUID() })).not.toBeNull();
    expect(await releaseBarrier(pool, runId, "after_admission_commit_before_http_response", "operator")).toEqual({ released: true });
    expect(await armControl(pool, runId, "drop_response", "after_admission_commit_before_http_response"))
      .toEqual({ accepted: false, reason: "checkpoint_already_used" });
    expect(await commands()).toEqual(["drop_response:APPLIED"]);
  });

  it("cancels a crash command whose barrier timed out, so it can be armed again", async () => {
    await armControl(pool, runId, "crash_worker", "worker_after_claim");
    const barrier = (await parkWorker(2))!;
    expect(await awaitRelease(pool, runId, barrier, "worker_after_claim", 100, 20)).toBe("timeout");
    expect((await commands()).at(-1)).toBe("crash_worker:CANCELLED");
    expect((await refusals()).at(-1)).toBe("barrier_timeout");
    expect((await armControl(pool, runId, "crash_worker", "worker_after_claim")).accepted).toBe(true);
  });

  it("disarms the crash when the operator releases its worker barrier", async () => {
    await parkWorker(3);
    expect(await releaseBarrier(pool, runId, "worker_after_claim", "operator")).toEqual({ released: true });
    expect((await commands()).at(-1)).toBe("crash_worker:CANCELLED");
    expect((await refusals()).at(-1)).toBe("barrier_released");
    expect(await releaseBarrier(pool, runId, "worker_after_claim", "operator")).toEqual({ released: false, reason: "checkpoint_already_released" });
  });

  it("cancels the command instead of stranding it when the checkpoint key was already used", async () => {
    await armControl(pool, runId, "crash_worker", "worker_after_claim");
    // Another order in this run reaching the same checkpoint at the same generation.
    expect(await parkWorker(3)).toBeNull();
    expect((await commands()).at(-1)).toBe("crash_worker:CANCELLED");
    expect((await refusals()).at(-1)).toBe("checkpoint_already_used");
    expect((await armControl(pool, runId, "crash_worker", "worker_after_claim")).accepted).toBe(true);
  });

  it("refuses to release a barrier claimed for a kill, and records the exit once", async () => {
    await parkWorker(5, "wchild0000000-5");
    const parked = (await parkedWorkers(pool)).find(row => row.generation === 5)!;
    expect(parked.owner).toBe("wchild0000000-5");
    expect(await claimKill(pool, parked, { childPid: 4242, childSequence: 5, owner: parked.owner! })).toBe(true);
    expect(await releaseBarrier(pool, runId, "worker_after_claim", "operator")).toEqual({ released: false, reason: "checkpoint_claimed_by_kill" });
    const observedAt = "2026-11-05T00:00:00.000Z";
    const exit = { childPid: 4242, childSequence: 5, owner: parked.owner!, exitCode: null, exitSignal: "SIGKILL", observedAt };
    await recordExit(pool, parked, exit);
    await recordExit(pool, parked, exit);
    const exits = await pool.query("SELECT 1 FROM app.events WHERE run_id = $1 AND event_type = 'worker.process_exited'", [runId]);
    expect(exits.rowCount).toBe(1);
    expect(await releaseBarrier(pool, runId, "worker_after_claim", "operator")).toEqual({ released: false, reason: "checkpoint_already_released" });
    expect((await commands()).at(-1)).toBe("crash_worker:APPLIED");
  });
});
