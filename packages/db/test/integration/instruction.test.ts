import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyPurchaseInstruction, armControl, createPool, createRun, pendingBuyerInstruction } from "../../src/index.ts";
import { createMigratedTestDatabase, type TestDatabase } from "../../src/testing.ts";
import { FIXTURE_HASH } from "./rows.ts";

/**
 * M5 review round 2, findings 1 and 2: the buyer's instruction stays PENDING until the purchase it asked for
 * is terminal, and a terminal purchase consumes exactly the instruction the buyer named — never an armed F2
 * instruction that is still waiting. Own database, because one run may be ACTIVE at a time.
 */
let db: TestDatabase;
let pool: ReturnType<typeof createPool>;
let runId: string;

beforeAll(async () => {
  db = await createMigratedTestDatabase();
  pool = createPool(db.runtime, { applicationName: "m5-instruction", max: 4 });
  runId = (await createRun(pool, { paymentMode: "simulated", fixtureHash: FIXTURE_HASH })).runId;
});

afterAll(async () => {
  await pool.end();
  await db.drop();
});

describe("M5 buyer instruction lifecycle", () => {
  it("consumes exactly the instruction the buyer named, once, and leaves the other pending", async () => {
    const purchase = await armControl(pool, runId, "purchase", null);
    const duplicate = await armControl(pool, runId, "duplicate_purchase", null);
    const purchaseId = purchase.accepted ? purchase.commandId : undefined;
    const duplicateId = duplicate.accepted ? duplicate.commandId : undefined;
    if (!purchaseId || !duplicateId) throw new Error("both instructions must arm");
    expect(await pendingBuyerInstruction(pool, runId)).toEqual({ commandId: purchaseId, duplicate: false });

    const orderId = randomUUID();
    expect(await applyPurchaseInstruction(pool, runId, orderId, duplicateId)).toBe(true);
    expect(await applyPurchaseInstruction(pool, runId, orderId, duplicateId)).toBe(false);
    expect(await applyPurchaseInstruction(pool, runId, orderId, randomUUID())).toBe(false);

    expect(await pendingBuyerInstruction(pool, runId)).toEqual({ commandId: purchaseId, duplicate: false });
    const events = await pool.query("SELECT safe_payload->>'control' AS control, correlation_id FROM app.events WHERE run_id = $1 AND event_type = 'scenario.applied'", [runId]);
    expect(events.rows).toEqual([{ control: "duplicate_purchase", correlation_id: orderId }]);
  });
});
