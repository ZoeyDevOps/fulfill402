import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DATASET_SHA256, DATASET_VERSION, JOB_TYPE, SafeError, type OrderInput, type OrderStatus, type PaymentQuote } from "@fulfill402/contracts";
import { createChallenge, createQuote, createSimulatedAuthorization, encodeChallenge, hashOrderInput } from "@fulfill402/payments";
import { readBuyerJournal } from "../../src/journal.ts";
import { purchase, type PurchaseOptions } from "../../src/purchase-client.ts";
import { BuyerBusyError } from "../../src/state.ts";

const roots: string[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true }); });
function stateDir(): string { const value = mkdtempSync(join(tmpdir(), "f402-m2-buyer-")); roots.push(value); return value; }
function json(value: unknown, status = 202): Response { return new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } }); }

function server(options: { lostIntent?: boolean; lostPaid?: boolean; loseRecovery?: boolean; unresolved?: boolean; stalled?: boolean; origin?: string; quote?: (value: PaymentQuote) => void } = {}) {
  const runId = randomUUID();
  const orderId = randomUUID();
  const origin = options.origin ?? "http://127.0.0.1:3402";
  const input: OrderInput = { runId, jobType: JOB_TYPE, datasetVersion: DATASET_VERSION, fixtureHash: DATASET_SHA256 };
  const path = `/api/orders/${orderId}`;
  const quote = createQuote(`${origin}${path}/purchase`);
  options.quote?.(quote);
  let current: OrderStatus = { orderId, runId, mode: "simulated", inputHash: hashOrderInput(input), quote,
    purchaseUrl: quote.resourceUrl, statusUrl: `${origin}${path}`, resultUrl: `${origin}${path}/result`,
    paymentState: null, executionState: "AWAITING_PAYMENT" };
  let lostIntent = false;
  let lostPaid = false;
  let lostRecovery = false;
  let authorizations = 0;
  const keys: string[] = [];
  const headers: string[] = [];
  const requestUrls: string[] = [];
  let beforePaid: (() => Promise<void>) | undefined;
  let challenged: ReturnType<typeof createChallenge> | undefined;
  const fetcher: typeof fetch = async (url, init) => {
    const at = new URL(String(url));
    requestUrls.push(at.origin);
    expect(init?.redirect).toBe("error");
    expect(init?.signal).toBeDefined();
    const supplied = new Headers(init?.headers);
    expect(supplied.has("Authorization")).toBe(true);
    if (at.pathname === "/api/orders") {
      keys.push(supplied.get("Idempotency-Key") ?? "");
      expect(JSON.parse(String(init?.body))).toEqual(input);
      if (options.lostIntent && !lostIntent) { lostIntent = true; throw new Error("lost initial intent response"); }
      return json(current, keys.length === 1 ? 201 : 200);
    }
    if (at.pathname === path) {
      if (options.loseRecovery && lostPaid && !lostRecovery) { lostRecovery = true; throw new Error("status temporarily unavailable"); }
      return json(current);
    }
    if (at.pathname === `${path}/purchase`) {
      const header = supplied.get("PAYMENT-SIGNATURE");
      if (!header) return new Response("{}", { status: 402, headers: { "PAYMENT-REQUIRED": encodeChallenge(challenged ?? createChallenge(quote)) } });
      await beforePaid?.();
      headers.push(header);
      // stalled: the first paid request is bound but its API process stops before settling.
      current = options.stalled && headers.length === 1
        ? { ...current, paymentState: "SUBMITTING", executionState: "PAYMENT_PENDING" }
        : { ...current, paymentState: options.unresolved ? "UNRESOLVED" : "SETTLED", executionState: options.unresolved ? "PAYMENT_UNRESOLVED" : "QUEUED" };
      if (options.lostPaid && !lostPaid) { lostPaid = true; throw new Error("lost paid response"); }
      return json(current);
    }
    throw new Error("unexpected request");
  };
  const args: PurchaseOptions = { stateDir: stateDir(), apiBaseUrl: "http://127.0.0.1:3402", publicOrigin: origin,
    token: `f402_buyer_${"a".repeat(64)}`, runId, fetch: fetcher,
    prepareAuthorization: value => { authorizations++; return createSimulatedAuthorization(value); } };
  return { args, runId, orderId, quote, input, keys, headers, requestUrls,
    // Orders created: one per distinct idempotency key, so a client that changed its key would count twice.
    counts: () => ({ creations: new Set(keys).size, authorizations }), status: () => current,
    setBeforePaid: (value: () => Promise<void>) => { beforePaid = value; },
    setChallenge: (value: ReturnType<typeof createChallenge>) => { challenged = value; } };
}

describe("durable purchase client", () => {
  it("persists one authorization before dispatch and reuses the same order after a dropped paid response and restart", async () => {
    const remote = server({ lostPaid: true, loseRecovery: true });
    const first = await purchase(remote.args);
    expect(first.state).toBe("unresolved");
    const journal = readBuyerJournal(remote.args.stateDir, remote.runId)!;
    expect(journal.dispatched).toBe(true);
    expect(journal.authorization).toBe(remote.headers[0]);
    const restarted = await purchase(remote.args);
    expect(restarted).toMatchObject({ state: "admitted", recovered: true, orderId: remote.orderId, paymentState: "SETTLED" });
    expect(remote.counts()).toEqual({ creations: 1, authorizations: 1 });
    expect(remote.headers).toHaveLength(1);
  });

  it("recovers a lost intent response with the original durable key before creating any authorization", async () => {
    const remote = server({ lostIntent: true });
    await expect(purchase(remote.args)).rejects.toMatchObject({ code: "settlement_unresolved" });
    expect(remote.counts()).toEqual({ creations: 1, authorizations: 0 });
    const retainedKey = readBuyerJournal(remote.args.stateDir, remote.runId)!.intent.idempotencyKey;
    expect((await purchase(remote.args)).state).toBe("admitted");
    expect(remote.keys).toEqual([retainedKey, retainedKey]);
    expect(remote.counts()).toEqual({ creations: 1, authorizations: 1 });
  });

  it("keeps an unresolved response on read recovery without generating or dispatching another authorization", async () => {
    const remote = server({ unresolved: true });
    expect((await purchase(remote.args)).state).toBe("pending");
    expect((await purchase(remote.args)).state).toBe("pending");
    expect(remote.counts()).toEqual({ creations: 1, authorizations: 1 });
    expect(remote.headers).toHaveLength(1);
  });

  it("does not replace an authorization merely because the quote expires while settlement is unresolved", async () => {
    const remote = server({ unresolved: true });
    await purchase(remote.args);
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 600_000);
    expect((await purchase(remote.args)).state).toBe("pending");
    expect(remote.counts().authorizations).toBe(1);
    expect(remote.headers).toHaveLength(1);
  });

  it("resends the identical journaled authorization when the server reports a submission it never settled", async () => {
    const remote = server({ stalled: true });
    expect(await purchase(remote.args)).toMatchObject({ state: "pending", paymentState: "SUBMITTING" });
    expect(await purchase(remote.args)).toMatchObject({ state: "admitted", paymentState: "SETTLED", recovered: true });
    expect(remote.counts().authorizations).toBe(1);
    expect(remote.headers).toHaveLength(2);
    expect(remote.headers[1]).toBe(remote.headers[0]);
    // Once admitted, later runs only read.
    expect((await purchase(remote.args)).state).toBe("admitted");
    expect(remote.headers).toHaveLength(2);
  });

  it("does not resend a stalled submission whose authorization has expired, and never replaces it", async () => {
    const remote = server({ stalled: true });
    await purchase(remote.args);
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 600_000);
    expect(await purchase(remote.args)).toMatchObject({ state: "pending", paymentState: "SUBMITTING" });
    expect(remote.counts().authorizations).toBe(1);
    expect(remote.headers).toHaveLength(1);
  });

  it("resends only the retained payload when a submission never reached the server", async () => {
    const remote = server();
    const delegate = remote.args.fetch!;
    let withheld: string | undefined;
    remote.args.fetch = async (url, init) => {
      const header = new Headers(init?.headers).get("PAYMENT-SIGNATURE");
      if (header && withheld === undefined) { withheld = header; throw new Error("request did not arrive"); }
      return delegate(url, init);
    };
    expect((await purchase(remote.args)).state).toBe("pending");
    expect(remote.headers).toHaveLength(0);
    expect((await purchase(remote.args)).state).toBe("admitted");
    expect(remote.counts().authorizations).toBe(1);
    expect(remote.headers).toEqual([withheld]);
  });

  it("serializes competing client processes before a second authorization can be created", async () => {
    const remote = server();
    let reached!: () => void;
    let release!: () => void;
    const atPaid = new Promise<void>(resolve => { reached = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    remote.setBeforePaid(async () => { reached(); await gate; });
    const first = purchase(remote.args);
    await atPaid;
    await expect(purchase(remote.args)).rejects.toBeInstanceOf(BuyerBusyError);
    expect(remote.counts().authorizations).toBe(1);
    release();
    expect((await first).state).toBe("admitted");
  });

  it.each(["network", "asset", "payTo", "amount"] as const)("rejects a challenge with changed %s before creating an authorization", async field => {
    const remote = server();
    const challenge = createChallenge(remote.quote);
    const accepted = challenge.accepts[0]!;
    if (field === "network") accepted.network = "eip155:8453";
    if (field === "asset") accepted.asset = `0x${"3".repeat(40)}`;
    if (field === "payTo") accepted.payTo = `0x${"4".repeat(40)}`;
    if (field === "amount") accepted.amount = "20000";
    remote.setChallenge(challenge);
    await expect(purchase(remote.args)).rejects.toMatchObject({ code: "payment_policy_rejected" });
    expect(remote.counts().authorizations).toBe(0);
    expect(remote.headers).toHaveLength(0);
    expect(readBuyerJournal(remote.args.stateDir, remote.runId)?.authorization).toBeUndefined();
  });

  it("rejects a wrong immutable quote before creating an authorization", async () => {
    const remote = server({ quote: value => { value.payTo = `0x${"5".repeat(40)}`; } });
    await expect(purchase(remote.args)).rejects.toMatchObject({ code: "payment_policy_rejected" });
    expect(remote.counts().authorizations).toBe(0);
  });

  it.each(["validity", "payer"] as const)("rejects an injected authorization with changed %s before journal publication or dispatch", async field => {
    const remote = server();
    let prepared = 0;
    remote.args.prepareAuthorization = quote => {
      prepared++;
      const value = JSON.parse(Buffer.from(createSimulatedAuthorization(quote), "base64").toString("utf8")) as {
        payload: { authorization: { validBefore: string; from: string } };
      };
      if (field === "validity") value.payload.authorization.validBefore = String(Math.floor(Date.now() / 1000) + 180);
      else value.payload.authorization.from = `0x${"8".repeat(40)}`;
      return Buffer.from(JSON.stringify(value), "utf8").toString("base64");
    };
    await expect(purchase(remote.args)).rejects.toMatchObject({ code: "payment_policy_rejected" });
    expect(prepared).toBe(1);
    expect(readBuyerJournal(remote.args.stateDir, remote.runId)?.authorization).toBeUndefined();
    expect(remote.headers).toHaveLength(0);
  });

  it("uses an explicitly trusted internal transport while retaining the canonical public origin", async () => {
    const remote = server();
    remote.args.apiBaseUrl = "http://api:3000";
    expect((await purchase(remote.args)).state).toBe("admitted");
    expect(remote.requestUrls.every(origin => origin === "http://api:3000")).toBe(true);
    expect(readBuyerJournal(remote.args.stateDir, remote.runId)?.order?.quote.resourceUrl.startsWith("http://127.0.0.1:3402/")).toBe(true);
  });

  it("does not permit another idempotency key to replace a retained intent", async () => {
    const remote = server({ unresolved: true });
    await purchase(remote.args);
    await expect(purchase({ ...remote.args, idempotencyKey: "another_valid_key_1234" })).rejects.toMatchObject({ code: "idempotency_conflict" });
    expect(remote.counts().authorizations).toBe(1);
  });

  it("refuses a malformed retained journal without reflecting its contents or creating a new authorization", async () => {
    const remote = server({ unresolved: true });
    await purchase(remote.args);
    const path = join(remote.args.stateDir, "journal", `${remote.runId}.intent.json`);
    const source = readFileSync(path, "utf8");
    const { writeFileSync } = await import("node:fs");
    const seeded = "private_seeded_payload_not_for_output";
    writeFileSync(path, JSON.stringify({ ...JSON.parse(source), unexpected: seeded }));
    try { await purchase(remote.args); throw new Error("expected refusal"); } catch (error) {
      expect(error).toBeInstanceOf(SafeError);
      expect((error as Error).message).not.toContain(seeded);
      expect((error as Error).message).not.toContain(path);
    }
    expect(remote.counts().authorizations).toBe(1);
  });
});
