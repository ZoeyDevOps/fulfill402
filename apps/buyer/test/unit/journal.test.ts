import { randomUUID } from "node:crypto";
import { lstatSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DATASET_SHA256, DATASET_VERSION, JOB_TYPE, type OrderInput, type OrderStatus } from "@fulfill402/contracts";
import { createQuote, createSimulatedAuthorization, hashOrderInput } from "@fulfill402/payments";
import { initializeBuyerJournal, publishAuthorization, publishDispatch, publishIntent, publishOrder, readBuyerJournal, type BuyerJournal } from "../../src/journal.ts";
import { acquireLease, type BuyerLease } from "../../src/state.ts";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "f402-m2-journal-"));
  roots.push(dir);
  const runId = randomUUID();
  const orderId = randomUUID();
  const input: OrderInput = { runId, jobType: JOB_TYPE, datasetVersion: DATASET_VERSION, fixtureHash: DATASET_SHA256 };
  initializeBuyerJournal(dir);
  const quote = createQuote(`http://127.0.0.1:3402/api/orders/${orderId}/purchase`);
  const order: OrderStatus = { orderId, runId, mode: "simulated", inputHash: hashOrderInput(input), quote,
    purchaseUrl: quote.resourceUrl, statusUrl: `http://127.0.0.1:3402/api/orders/${orderId}`, resultUrl: `http://127.0.0.1:3402/api/orders/${orderId}/result`,
    paymentState: null, executionState: "AWAITING_PAYMENT" };
  return { dir, runId, orderId, input, order, quote };
}

describe("private buyer journal", () => {
  it("keeps immutable intent/order/authorization bytes across a restart", () => {
    const f = fixture();
    const lease = acquireLease(f.dir, "cli");
    const initial = publishIntent(f.dir, { input: f.input, inputHash: hashOrderInput(f.input), idempotencyKey: "retained_intent_key_123" }, lease);
    publishOrder(f.dir, initial, f.order, lease);
    const ready = readBuyerJournal(f.dir, f.runId) as BuyerJournal & { order: OrderStatus };
    const header = createSimulatedAuthorization(f.quote);
    publishAuthorization(f.dir, ready, header, lease);
    publishDispatch(f.dir, ready, lease);
    lease.release();
    const restored = readBuyerJournal(f.dir, f.runId)!;
    expect(restored.intent.idempotencyKey).toBe(initial.idempotencyKey);
    expect(restored.order?.orderId).toBe(f.orderId);
    expect(restored.authorization).toBe(header);
    expect(restored.dispatched).toBe(true);
    if (process.platform !== "win32") {
      expect(lstatSync(join(f.dir, "journal", `${f.runId}.authorization.json`)).mode & 0o777).toBe(0o600);
      expect(lstatSync(join(f.dir, "journal")).mode & 0o777).toBe(0o700);
    }
  });

  it("cannot overwrite an authorization published by a successor after an old holder's final check", () => {
    const f = fixture();
    const ordinary = { assertHeld() {} } as unknown as BuyerLease;
    const initial = publishIntent(f.dir, { input: f.input, inputHash: hashOrderInput(f.input), idempotencyKey: "retained_intent_key_123" }, ordinary);
    publishOrder(f.dir, initial, f.order, ordinary);
    const ready = readBuyerJournal(f.dir, f.runId) as BuyerJournal & { order: OrderStatus };
    const oldHeader = createSimulatedAuthorization(f.quote);
    const successorHeader = createSimulatedAuthorization(f.quote);
    let checks = 0;
    const resumedOld = { assertHeld() {
      if (++checks === 2) {
        // The old process resumes immediately after an earlier ownership check; the successor's
        // fully published authorization is already authoritative when its late link executes.
        publishAuthorization(f.dir, ready, successorHeader, ordinary);
      }
    } } as unknown as BuyerLease;
    expect(publishAuthorization(f.dir, ready, oldHeader, resumedOld)).toBe(successorHeader);
    expect(readBuyerJournal(f.dir, f.runId)?.authorization).toBe(successorHeader);
  });

  it("refuses orphaned authorization state instead of generating a new intent", () => {
    const f = fixture();
    writeFileSync(join(f.dir, "journal", `${f.runId}.authorization.json`), "{}", { mode: 0o600 });
    expect(() => readBuyerJournal(f.dir, f.runId)).toThrow(/retained buyer journal/);
  });

  it.skipIf(process.platform === "win32")("refuses a journal-file symlink without changing its target", () => {
    const f = fixture();
    const lease = acquireLease(f.dir, "cli");
    const initial = publishIntent(f.dir, { input: f.input, inputHash: hashOrderInput(f.input), idempotencyKey: "retained_intent_key_123" }, lease);
    publishOrder(f.dir, initial, f.order, lease);
    const target = join(f.dir, "outside-private-state");
    writeFileSync(target, "preserve this sentinel", { mode: 0o600 });
    const path = join(f.dir, "journal", `${f.runId}.authorization.json`);
    symlinkSync(target, path);
    expect(() => readBuyerJournal(f.dir, f.runId)).toThrow(/retained buyer journal/);
    expect(readFileSync(target, "utf8")).toBe("preserve this sentinel");
    unlinkSync(path);
    lease.release();
  });
});
