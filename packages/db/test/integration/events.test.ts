import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SafeError, TRACE_SCHEMA_VERSION, type NewEvent } from "@fulfill402/contracts";
import { createEvidenceLog } from "@fulfill402/contracts/evidence";
import { completeRun, createPool, createRun, readEvents, sqlState, withRunTransaction } from "../../src/index.ts";
import { createGate, createMigratedTestDatabase, dropAll, waitFor, type TestDatabase } from "../../src/testing.ts";
import { FIXTURE_HASH, insertOrder } from "./rows.ts";

const evidence = createEvidenceLog("events");
let db: TestDatabase;
let pool: pg.Pool;
let observer: pg.Pool;

beforeAll(async () => {
  db = await createMigratedTestDatabase();
  pool = createPool(db.runtime, { applicationName: "test-events", max: 30 });
  observer = createPool(db.runtime, { applicationName: "test-events-observer", max: 2 });
});

afterAll(async () => {
  evidence.flush();
  await pool?.end();
  await observer?.end();
  if (db) await dropAll([db]);
});

const intent = (orderId: string, data: NewEvent["data"] = {}): NewEvent => ({
  eventType: "order.intent_created",
  entityType: "order",
  entityId: orderId,
  actor: "api",
  data,
});

async function allSeqs(runId: string): Promise<number[]> {
  const { rows } = await pool.query<{ seq: string }>("SELECT seq FROM app.events WHERE run_id = $1 ORDER BY seq", [runId]);
  return rows.map(row => Number(row.seq));
}

async function orderCount(runId: string): Promise<number> {
  const { rows } = await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM app.orders WHERE run_id = $1", [runId]);
  return rows[0]!.n;
}

async function withActiveRun(work: (runId: string) => Promise<void>): Promise<void> {
  const { runId } = await createRun(pool, { paymentMode: "simulated", fixtureHash: FIXTURE_HASH });
  try {
    await work(runId);
  } finally {
    await completeRun(pool, runId);
  }
}

/** Backends of this test database blocked on a lock (same role, so wait details are visible). */
async function blockedOnLock(): Promise<number> {
  const { rows } = await observer.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock' AND application_name = 'test-events'`,
  );
  return rows[0]!.n;
}

describe("run creation", () => {
  it("starts one run with run.started at seq 1 and refuses a second active run", async () => {
    const { runId, seq } = await createRun(pool, { paymentMode: "simulated", fixtureHash: FIXTURE_HASH });
    expect(seq).toBe(1);
    let code: string | undefined;
    try {
      await createRun(pool, { paymentMode: "simulated", fixtureHash: FIXTURE_HASH });
    } catch (error) {
      code = (error as SafeError).code;
    }
    expect(code).toBe("active_run_exists");
    expect(await completeRun(pool, runId)).toBe(2);
    const page = await readEvents(pool, runId, 0);
    expect(page.events.map(event => [event.seq, event.eventType, event.paymentMode, event.schemaVersion])).toEqual([
      [1, "run.started", "simulated", TRACE_SCHEMA_VERSION],
      [2, "run.completed", "simulated", TRACE_SCHEMA_VERSION],
    ]);
  });
});

describe("mutation and event atomicity", () => {
  it("commits a domain row and its event together, and rolls both back together", async () => {
    await withActiveRun(async runId => {
      const committed = await withRunTransaction(pool, runId, async tx => {
        const orderId = await insertOrder(tx, runId);
        return { orderId, ...(await tx.appendEvent(intent(orderId))) };
      });
      expect(committed.seq).toBe(2);
      expect(await orderCount(runId)).toBe(1);

      await expect(
        withRunTransaction(pool, runId, async tx => {
          const orderId = await insertOrder(tx, runId);
          await tx.appendEvent(intent(orderId));
          throw new Error("abort after both writes");
        }),
      ).rejects.toThrow("abort after both writes");
      expect(await orderCount(runId)).toBe(1);
      expect(await allSeqs(runId)).toEqual([1, 2]);

      // A transaction refused at COMMIT (deferred invariant) also loses its event.
      const failedAtCommit = await withRunTransaction(pool, runId, async tx => {
        const orderId = await insertOrder(tx, runId);
        await tx.query("INSERT INTO app.admission_outbox (id, order_id) VALUES (gen_random_uuid(), $1)", [orderId]);
        await tx.appendEvent(intent(orderId));
      }).then(
        () => "committed",
        error => sqlState(error),
      );
      expect(failedAtCommit).toBe("F4004");
      expect(await orderCount(runId)).toBe(1);

      // The rolled-back sequence numbers are reused: no gaps.
      const next = await withRunTransaction(pool, runId, async tx => tx.appendEvent(intent(committed.orderId)));
      expect(next.seq).toBe(3);
      expect(await allSeqs(runId)).toEqual([1, 2, 3]);
      evidence.record("atomicity", { committedTogether: true, rolledBackTogether: true, refusedAtCommitRolledBack: true, gaplessAfterRollback: true });
    });
  });

  it("refuses unsafe events before writing anything", async () => {
    await withActiveRun(async runId => {
      const unsafe = withRunTransaction(pool, runId, async tx => {
        const orderId = await insertOrder(tx, runId);
        await tx.appendEvent(intent(orderId, { note: `f402_buyer_${"ab".repeat(32)}` }));
      });
      await expect(unsafe).rejects.toBeInstanceOf(SafeError);
      expect(await orderCount(runId)).toBe(0);
      // Below the application allowlist, the table refuses credential-named keys, supplied
      // sequences, a mode that differs from the run, and rewriting history.
      const direct = (sql: string, values: unknown[]) => pool.query(sql, values).then(() => "accepted", error => sqlState(error));
      expect(await direct("INSERT INTO app.events (run_id, event_type, entity_type, entity_id, actor, safe_payload) VALUES ($1, 'run.started', 'run', 'r', 'api', $2)", [runId, JSON.stringify({ signature: "x" })])).toBe("23514");
      expect(await direct("INSERT INTO app.events (run_id, seq, event_type, entity_type, entity_id, actor) VALUES ($1, 99, 'run.started', 'run', 'r', 'api')", [runId])).toBe("F4006");
      expect(await direct("INSERT INTO app.events (run_id, event_type, entity_type, entity_id, actor, mode) VALUES ($1, 'run.started', 'run', 'r', 'api', 'base-sepolia')", [runId])).toBe("F4006");
      expect(await direct("UPDATE app.events SET event_type = 'run.completed' WHERE run_id = $1", [runId])).toBe("42501");
      // The sequence moves only by appending events, so it cannot be advanced to leave a gap.
      expect(await direct("UPDATE app.demo_runs SET next_event_seq = next_event_seq + 1 WHERE id = $1", [runId])).toBe("F4001");
      expect(await allSeqs(runId)).toEqual([1]);
    });
  });
});

describe("payload size limits", () => {
  it("accepts a payload the guard allows even though jsonb renders it larger", async () => {
    await withActiveRun(async runId => {
      const data: Record<string, string> = {};
      for (let i = 0; JSON.stringify(data).length < 4000; i += 1) data[`note${i}`] = "lorem ipsum dolor sit amet ".repeat(5).trim();
      const compact = Buffer.byteLength(JSON.stringify(data));
      const { rows } = await pool.query<{ n: number }>("SELECT octet_length($1::jsonb::text) AS n", [JSON.stringify(data)]);
      expect(compact).toBeLessThanOrEqual(4096);
      expect(rows[0]!.n).toBeGreaterThan(4096);
      const appended = await withRunTransaction(pool, runId, async tx =>
        tx.appendEvent({ eventType: "worker.checkpoint_reached", entityType: "worker", entityId: "worker-1", actor: "worker", data }),
      );
      expect(appended.seq).toBe(2);
      evidence.record("payload_headroom", { compactBytes: compact, jsonbTextBytes: rows[0]!.n, accepted: true });
    });
  });
});

describe("commit-ordered sequence under concurrency", () => {
  it("holds a later transaction behind a delayed one, so readers never skip an event", async () => {
    await withActiveRun(async runId => {
      const appended = createGate();
      const release = createGate();
      const first = withRunTransaction(pool, runId, async tx => {
        const event = await tx.appendEvent(intent(await insertOrder(tx, runId)));
        appended.open();
        await release.opened; // the delayed transaction: allocated, not yet committed
        return event.seq;
      });
      await appended.opened;
      const second = withRunTransaction(pool, runId, async tx => (await tx.appendEvent(intent(await insertOrder(tx, runId)))).seq);
      await waitFor(async () => (await blockedOnLock()) === 1, "the second transaction to wait on the run row");

      const whileDelayed = await readEvents(observer, runId, 1);
      expect(whileDelayed.events).toEqual([]);
      expect(whileDelayed.cursor).toBe(1);

      release.open();
      const [firstSeq, secondSeq] = await Promise.all([first, second]);
      expect([firstSeq, secondSeq]).toEqual([2, 3]);
      const resumed = await readEvents(observer, runId, whileDelayed.cursor);
      expect(resumed.events.map(event => event.seq)).toEqual([2, 3]);
      evidence.record("delayed_transaction", {
        secondBlockedOnRunRow: true,
        readerSawNothingWhileDelayed: true,
        resumedSeqs: resumed.events.map(event => event.seq),
      });
    });
  });

  it("shows the control: an id-ordered cursor over a plain sequence does skip a delayed commit", async () => {
    const migrator = createPool(db.migrator, { applicationName: "test-control", max: 3 });
    try {
      await migrator.query("CREATE SCHEMA control; CREATE TABLE control.naive (id bigserial PRIMARY KEY, note text)");
      const a = await migrator.connect();
      const b = await migrator.connect();
      try {
        await a.query("BEGIN");
        await a.query("INSERT INTO control.naive (note) VALUES ('allocated first, committed last')");
        await b.query("INSERT INTO control.naive (note) VALUES ('allocated second, committed first')");
        const firstRead = await migrator.query<{ id: string }>("SELECT id FROM control.naive WHERE id > 0 ORDER BY id");
        const cursor = Number(firstRead.rows.at(-1)!.id);
        await a.query("COMMIT");
        const resumed = await migrator.query<{ id: string }>("SELECT id FROM control.naive WHERE id > $1 ORDER BY id", [cursor]);
        expect(cursor).toBe(2);
        expect(resumed.rows).toEqual([]); // id 1 committed after the reader passed it: skipped
        evidence.record("naive_cursor_control", { readerCursor: cursor, skippedIdsAfterResume: 1 });
      } finally {
        a.release();
        b.release();
      }
      await migrator.query("DROP SCHEMA control CASCADE");
    } finally {
      await migrator.end();
    }
  });

  it("lets a tailing reader see every committed event exactly once, in order, under 20 concurrent writers", async () => {
    await withActiveRun(async runId => {
      const writers = 20;
      let done = false;
      const seen: number[] = [];
      let pages = 0;
      const reader = (async () => {
        let cursor = 0;
        while (true) {
          const finished = done;
          const page = await readEvents(observer, runId, cursor, 7);
          pages += 1;
          page.events.forEach((event, index) => expect(event.seq).toBe(cursor + index + 1));
          seen.push(...page.events.map(event => event.seq));
          cursor = page.cursor;
          if (finished && page.events.length === 0) return;
        }
      })();
      const start = createGate();
      const results = Array.from({ length: writers }, () =>
        (async () => {
          await start.opened;
          return withRunTransaction(pool, runId, async tx => (await tx.appendEvent(intent(await insertOrder(tx, runId)))).seq);
        })(),
      );
      start.open();
      const seqs = await Promise.all(results);
      done = true;
      await reader;
      expect([...seqs].sort((a, b) => a - b)).toEqual(Array.from({ length: writers }, (_, i) => i + 2));
      expect(seen).toEqual(Array.from({ length: writers + 1 }, (_, i) => i + 1));
      evidence.record("concurrent_writers", { writers, eventsSeen: seen.length, duplicates: 0, gaps: 0, readerPages: pages > 0 });
    });
  });
});

describe("cursor pagination and reconnect", () => {
  it("pages from a saved cursor without loss or duplication", async () => {
    await withActiveRun(async runId => {
      for (let i = 0; i < 24; i += 1) {
        await withRunTransaction(pool, runId, async tx => {
          await tx.appendEvent({ eventType: "worker.checkpoint_reached", entityType: "worker", entityId: "worker-1", actor: "worker", data: { step: i } });
        });
      }
      const collected: number[] = [];
      let cursor = 0;
      // Each page uses a fresh connection, as a reconnecting client would.
      for (;;) {
        const client = new pg.Client(db.runtime);
        await client.connect();
        const page = await readEvents(client, runId, cursor, 10);
        await client.end();
        if (page.events.length === 0) break;
        collected.push(...page.events.map(event => event.seq));
        cursor = page.cursor;
      }
      expect(collected).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
      expect((await readEvents(pool, runId, 1000)).events).toEqual([]);
      expect((await readEvents(pool, runId, 1000)).cursor).toBe(1000);
      const page = await readEvents(pool, runId, 3, 2);
      expect(page.events.map(event => event.data)).toEqual([{ step: 2 }, { step: 3 }]);
      for (const [after, limit] of [[-1, 10], [1.5, 10], [0, 0], [0, 501]] as const) {
        await expect(readEvents(pool, runId, after, limit)).rejects.toBeInstanceOf(SafeError);
      }
      evidence.record("pagination", { events: collected.length, pageSize: 10, reconnectPerPage: true, lossless: true });
    });
  });
});

describe("short transactions", () => {
  it("terminates a run transaction that waits on something other than SQL", async () => {
    await withActiveRun(async runId => {
      const outcome = await withRunTransaction(
        pool,
        runId,
        async tx => {
          await tx.appendEvent(intent(await insertOrder(tx, runId)));
          // Waiting on a timer stands in for forbidden work inside the transaction (network, queue).
          await new Promise(resolve => setTimeout(resolve, 800));
          await tx.query("SELECT 1");
        },
        { lockTimeoutMs: 1000, statementTimeoutMs: 1000, idleTimeoutMs: 200 },
      ).then(
        () => "committed",
        () => "terminated",
      );
      expect(outcome).toBe("terminated");
      expect(await orderCount(runId)).toBe(0);
      expect(await allSeqs(runId)).toEqual([1]);
      evidence.record("idle_transaction_terminated", { idleTimeoutMs: 200, committed: false });
    });
  });
});
