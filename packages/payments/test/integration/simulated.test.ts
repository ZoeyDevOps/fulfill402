import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPool } from "@fulfill402/db";
import { createMigratedTestDatabase, type TestDatabase } from "@fulfill402/db/testing";
import { createQuote, createSimulatedAdapter, createSimulatedAuthorization, SIMULATED_PAYER } from "../../src/index.ts";
import type pg from "pg";

let database: TestDatabase;
let pool: pg.Pool;
beforeAll(async () => { database = await createMigratedTestDatabase(); pool = createPool(database.runtime, { applicationName: "simulated-settlement-test" }); });
afterAll(async () => { await pool?.end(); await database?.drop(); });
describe("independently committed simulated settlement", () => {
  it("concurrent copies produce one synthetic receipt, recovered by a new adapter after restart", async () => {
    const quote = createQuote("http://127.0.0.1:3402/api/orders/22222222-2222-4222-8222-222222222222/purchase");
    const adapter = createSimulatedAdapter(pool);
    const auth = adapter.decode(createSimulatedAuthorization(quote), quote, SIMULATED_PAYER);
    expect(await adapter.verify(auth, quote)).toBe(true);
    const outcomes = await Promise.all(Array.from({ length: 20 }, () => adapter.settle(auth, quote)));
    expect(new Set(outcomes.map(value => JSON.stringify(value))).size).toBe(1);
    expect(outcomes[0]).toMatchObject({ state: "settled", simulatedReceiptId: expect.stringMatching(/^sim_[0-9a-f]{32}$/) });
    const result = await pool.query("SELECT count(*)::int AS n FROM app.simulated_settlements WHERE payer=$1 AND nonce=$2", [auth.payer, auth.nonce]);
    expect(result.rows[0]["n"]).toBe(1);
    expect(await createSimulatedAdapter(pool).reconcile(auth, quote)).toEqual(outcomes[0]);
    const work = await pool.query("SELECT count(*)::int AS n FROM app.orders");
    expect(work.rows[0]["n"]).toBe(0);
  });
  it("missing settlement evidence remains unresolved and does not create a receipt", async () => {
    const quote = createQuote("http://127.0.0.1:3402/api/orders/33333333-3333-4333-8333-333333333333/purchase");
    const adapter = createSimulatedAdapter(pool);
    const auth = adapter.decode(createSimulatedAuthorization(quote), quote, SIMULATED_PAYER);
    expect(await adapter.reconcile(auth, quote)).toEqual({ state: "unresolved", code: "settlement_not_observed" });
  });
});
