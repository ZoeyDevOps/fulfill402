// M0 / F402-001: the application seam around the official SDK, against real Postgres 17.
// Chain access is the StubChain (src/chain-stub.ts); nothing here is chain evidence.
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { decodePaymentSignatureHeader } from "@x402/core/http";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import {
  BOUNDARY_SCHEMA_SQL,
  BUYER_TOKEN_PREFIX,
  createCoordinator,
  issueBuyerCredential,
  type Coordinator,
} from "../src/boundary-coordinator.ts";
import { readJournal, writeJournal } from "../src/buyer-journal.ts";
import { createPool, requireDatabaseUrl, serverVersion } from "../src/db.ts";
import { createEvidenceLog } from "../src/evidence.ts";
import { listen, type RunningServer } from "../src/http-util.ts";
import { createBuyer, createX402Fixture, type Buyer, type X402Fixture } from "../src/x402-fixture.ts";

const evidence = createEvidenceLog("boundary");
let pool: pg.Pool;
let probeClient: pg.Client;
let fx: X402Fixture;
let coordinator: Coordinator;
let shop: RunningServer;
let journalDir: string;
let postgresVersion = "";
const settleProbes: { paymentState: string | null; outboxRows: number }[] = [];

beforeAll(async () => {
  pool = createPool();
  postgresVersion = await serverVersion(pool);
  expect(postgresVersion).toMatch(/^17\./);
  await pool.query(BOUNDARY_SCHEMA_SQL);

  // A separate connection observes what is committed when /settle arrives.
  probeClient = new pg.Client({ connectionString: requireDatabaseUrl() });
  await probeClient.connect();

  fx = await createX402Fixture();
  fx.facilitator.onSettleRequest = async (payload: PaymentPayload) => {
    const auth = (payload.payload as { authorization: { from: string; nonce: string } }).authorization;
    const { rows } = await probeClient.query(
      `SELECT p.state,
              (SELECT count(*)::int FROM m0_boundary.admission_outbox o WHERE o.order_id = p.order_id) AS outbox
         FROM m0_boundary.payments p WHERE p.payer = $1 AND p.nonce = $2`,
      [auth.from.toLowerCase(), auth.nonce.toLowerCase()],
    );
    settleProbes.push({ paymentState: rows[0]?.state ?? null, outboxRows: rows[0]?.outbox ?? 0 });
  };
  coordinator = createCoordinator(pool, fx.server);
  shop = await listen(coordinator.app);
  journalDir = await mkdtemp(join(tmpdir(), "fulfill402-m0-journal-"));
});

afterAll(async () => {
  await shop?.close();
  await fx?.close();
  await probeClient?.end();
  await pool?.end();
  if (journalDir) await rm(journalDir, { recursive: true, force: true });
  evidence.flush({
    postgresServerVersion: postgresVersion,
    chainBoundary: "StubChain (synthetic; not chain evidence)",
  });
});

beforeEach(() => {
  coordinator.lifecycle.length = 0;
  coordinator.faults.crashAfterBinding = false;
  coordinator.faults.dropAfterAdmission = false;
  coordinator.faults.beforeBinding = undefined;
  fx.hookLog.length = 0;
  fx.chain.calls.length = 0;
  fx.chain.settleMode = "confirm";
  fx.facilitator.requests.length = 0;
  fx.facilitator.settleDelayMs = 0;
  settleProbes.length = 0;
});

/** A buyer principal (local bearer credential) plus the wallet it pays from. */
interface Session {
  buyer: Buyer;
  buyerId: string;
  token: string;
}

async function createSession(): Promise<Session> {
  const buyerId = `buyer-${randomUUID()}`;
  return { buyer: createBuyer(), buyerId, token: await issueBuyerCredential(pool, buyerId) };
}

async function createOrder(session: Session, requirements: PaymentRequirements = fx.requirements): Promise<string> {
  const id = randomUUID();
  await pool.query(
    `INSERT INTO m0_boundary.orders (id, buyer_id, payer, state, requirements)
     VALUES ($1, $2, $3, 'AWAITING_PAYMENT', $4)`,
    [id, session.buyerId, session.buyer.address.toLowerCase(), JSON.stringify(requirements)],
  );
  return id;
}

function purchaseUrl(orderId: string): string {
  return `${shop.url}/orders/${orderId}/purchase`;
}

/** POST to the purchase route with an exact Authorization value (or none) and an optional payment. */
function purchase(orderId: string, authorization: string | undefined, paymentSignature?: string): Promise<Response> {
  const headers: Record<string, string> = {};
  if (authorization !== undefined) headers.Authorization = authorization;
  if (paymentSignature !== undefined) headers["PAYMENT-SIGNATURE"] = paymentSignature;
  return fetch(purchaseUrl(orderId), { method: "POST", headers });
}

function bearer(session: Session): string {
  return `Bearer ${session.token}`;
}

/** Buyer algorithm steps 2-4: challenge, one authorization, journal before dispatch. */
async function prepareAuthorization(session: Session, orderId: string): Promise<{ header: string; journal: string }> {
  const challenge = await purchase(orderId, bearer(session));
  expect(challenge.status).toBe(402);
  const required = session.buyer.http.getPaymentRequiredResponse(name => challenge.headers.get(name));
  const payload = await session.buyer.client.createPaymentPayload(required);
  const header = session.buyer.http.encodePaymentSignatureHeader(payload)["PAYMENT-SIGNATURE"]!;
  const journal = join(journalDir, `${orderId}.json`);
  await writeJournal(journal, { orderId, paymentSignatureHeader: header });
  return { header, journal };
}

function submit(session: Session, orderId: string, header: string): Promise<Response> {
  return purchase(orderId, bearer(session), header);
}

function statusRead(session: Session, orderId: string): Promise<Response> {
  return purchase(orderId, bearer(session));
}

/**
 * A deliberately naive recovery read: if the server answers with a challenge,
 * this buyer signs a fresh authorization, as @x402/fetch does (compatibility
 * §4.6). authorizationsCreated() then counts what such a buyer would have
 * signed during recovery, so "one authorization" is an observation.
 */
async function naiveRecoveryRead(session: Session, orderId: string): Promise<Response> {
  const response = await statusRead(session, orderId);
  if (response.headers.get("PAYMENT-REQUIRED")) {
    const required = session.buyer.http.getPaymentRequiredResponse(name => response.headers.get(name));
    await session.buyer.client.createPaymentPayload(required);
  }
  return response;
}

async function dbState(orderId: string) {
  const { rows } = await pool.query(
    `SELECT o.state AS order_state, p.state AS payment_state, p.tx_hash IS NOT NULL AS has_tx,
            (SELECT count(*)::int FROM m0_boundary.payments x WHERE x.order_id = o.id) AS payments,
            (SELECT count(*)::int FROM m0_boundary.admission_outbox x WHERE x.order_id = o.id) AS outbox
       FROM m0_boundary.orders o LEFT JOIN m0_boundary.payments p ON p.order_id = o.id
      WHERE o.id = $1`,
    [orderId],
  );
  return rows[0] as { order_state: string; payment_state: string | null; has_tx: boolean; payments: number; outbox: number };
}

async function connectionFailure(request: Promise<Response>): Promise<Error> {
  const outcome = await request.then(
    response => response,
    (error: unknown) => error as Error,
  );
  if (outcome instanceof Response) {
    throw new Error(`expected a connection failure, got HTTP ${outcome.status}`);
  }
  return outcome;
}

function settleRequests(): number {
  return fx.facilitator.requests.filter(request => request === "settle").length;
}

describe("payment boundary against Postgres 17", () => {
  it("issues the challenge from an intent that already exists, without changing state", async () => {
    const session = await createSession();
    const orderId = await createOrder(session);
    const response = await statusRead(session, orderId);
    expect(response.status).toBe(402);
    const required = session.buyer.http.getPaymentRequiredResponse(name => response.headers.get(name));
    expect(required.accepts).toEqual([fx.requirements]);
    expect(await dbState(orderId)).toMatchObject({ order_state: "AWAITING_PAYMENT", payments: 0, outbox: 0 });
    evidence.record("challenge_from_existing_intent", {
      postgresServerVersion: postgresVersion,
      status: response.status,
      orderStateAfterChallenge: (await dbState(orderId)).order_state,
    });
  });

  it("rejects missing, malformed, and wrong credentials before any order lookup, challenge, status, or receipt", async () => {
    const session = await createSession();
    const settledOrder = await createOrder(session);
    const unpaidOrder = await createOrder(session);
    const { header, journal } = await prepareAuthorization(session, settledOrder);
    expect((await submit(session, settledOrder, header)).status).toBe(202);
    const settleRequestsBefore = settleRequests();
    const settledBefore = await dbState(settledOrder);

    const lastHex = session.token.at(-1)!;
    const rejectedAuthorizations: [string, string | undefined][] = [
      ["missing", undefined],
      ["empty", ""],
      ["scheme only", "Bearer"],
      ["other scheme", `Basic ${Buffer.from("buyer:dummy-password").toString("base64")}`],
      ["token without scheme", session.token],
      ["extra field", `${bearer(session)} extra`],
      ["unissued well-formed token", `Bearer ${BUYER_TOKEN_PREFIX}${"0".repeat(64)}`],
      ["tampered issued token", `Bearer ${session.token.slice(0, -1)}${lastHex === "0" ? "1" : "0"}`],
      ["uppercased token", `Bearer ${session.token.toUpperCase()}`],
    ];
    const targets: [string, string][] = [
      ["settled order", settledOrder],
      ["unpaid order", unpaidOrder],
      ["nonexistent order", randomUUID()],
      ["malformed order id", "not-a-uuid"],
    ];

    coordinator.lifecycle.length = 0;
    fx.facilitator.requests.length = 0;
    const lookupsBefore = coordinator.counters.orderLookups;
    const journaled = (await readJournal(journal)).paymentSignatureHeader;
    const observed: string[] = [];
    for (const [authLabel, authorization] of rejectedAuthorizations) {
      for (const [targetLabel, orderId] of targets) {
        for (const payment of [undefined, journaled]) {
          const response = await purchase(orderId, authorization, payment);
          const body = await response.json();
          expect(response.status, `${authLabel} / ${targetLabel}`).toBe(401);
          expect(body).toEqual({ error: "unauthorized" });
          expect(response.headers.get("WWW-Authenticate")).toBe("Bearer");
          expect(response.headers.get("PAYMENT-RESPONSE")).toBeNull();
          expect(response.headers.get("PAYMENT-REQUIRED")).toBeNull();
          observed.push(`${response.status}:${JSON.stringify(body)}`);
        }
      }
    }

    // Malformed percent-encoding fails in Express routing, before the gate, and
    // is answered the same with or without a credential.
    const malformedEncoding = await Promise.all(
      [undefined, `Bearer ${BUYER_TOKEN_PREFIX}${"0".repeat(64)}`, bearer(session)].map(authorization =>
        purchase("%ZZ", authorization, journaled),
      ),
    );
    for (const response of malformedEncoding) {
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid_request" });
      expect(response.headers.get("PAYMENT-RESPONSE")).toBeNull();
    }

    const lookupsDuringRejections = coordinator.counters.orderLookups - lookupsBefore;
    const facilitatorRequestsDuringRejections = [...fx.facilitator.requests];
    const settledAfterRejections = await dbState(settledOrder);

    // Every rejection is identical, so status and body reveal nothing about the order.
    expect(new Set(observed).size).toBe(1);
    expect(lookupsDuringRejections).toBe(0);
    expect(facilitatorRequestsDuringRejections).toEqual([]);
    expect(new Set(coordinator.lifecycle)).toEqual(new Set(["rejected:unauthorized"]));
    expect(settledAfterRejections).toEqual(settledBefore);
    expect(await dbState(unpaidOrder)).toMatchObject({ order_state: "AWAITING_PAYMENT", payments: 0, outbox: 0 });

    // The same buyer, with its credential and journaled authorization, recovers the order.
    const recovered = await submit(session, settledOrder, journaled);
    const status = await naiveRecoveryRead(session, settledOrder);
    expect(recovered.status).toBe(202);
    expect(session.buyer.http.getPaymentSettleResponse(name => recovered.headers.get(name)).success).toBe(true);
    expect(status.status).toBe(202);
    expect(status.headers.get("PAYMENT-REQUIRED")).toBeNull();
    expect(settleRequestsBefore + settleRequests()).toBe(1);
    expect(session.buyer.authorizationsCreated()).toBe(1);
    expect(await dbState(settledOrder)).toMatchObject({ order_state: "QUEUED", payments: 1, outbox: 1 });

    evidence.record("credential_gate_rejections", {
      credentialVariants: rejectedAuthorizations.map(([label]) => label),
      targets: targets.map(([label]) => label),
      requests: observed.length,
      distinctResponses: [...new Set(observed)],
      orderLookupsDuringRejections: lookupsDuringRejections,
      facilitatorRequestsDuringRejections: facilitatorRequestsDuringRejections.length,
      malformedPercentEncodingStatuses: malformedEncoding.map(r => r.status),
      settledOrderAfterRejections: settledAfterRejections,
      recoveryWithSameCredential: { status: recovered.status, statusRead: status.status },
      totalSettleRequests: settleRequestsBefore + settleRequests(),
      authorizationsCreated: session.buyer.authorizationsCreated(),
    });
  });

  it("does not show one buyer's order to another authenticated buyer", async () => {
    const owner = await createSession();
    const other = await createSession();
    const orderId = await createOrder(owner);
    const otherOrder = await createOrder(other);
    const { header, journal } = await prepareAuthorization(owner, orderId);
    expect((await submit(owner, orderId, header)).status).toBe(202);
    const ownerBefore = await dbState(orderId);
    fx.facilitator.requests.length = 0;

    const statusAsOther = await statusRead(other, orderId);
    const resendAsOther = await submit(other, orderId, header);
    const missingAsOther = await statusRead(other, randomUUID());
    const malformedAsOther = await statusRead(other, "not-a-uuid");
    const ownOrderAsOther = await statusRead(other, otherOrder);
    // The owner's authorization against the other buyer's own order names the
    // wrong wallet, so it is refused before any binding lookup or facilitator call.
    const ownersAuthorizationOnOtherOrder = await submit(other, otherOrder, header);
    const bodies = await Promise.all([statusAsOther, resendAsOther, missingAsOther, malformedAsOther].map(r => r.json()));

    for (const response of [statusAsOther, resendAsOther, missingAsOther, malformedAsOther]) {
      expect(response.status).toBe(404);
      expect(response.headers.get("PAYMENT-RESPONSE")).toBeNull();
      expect(response.headers.get("PAYMENT-REQUIRED")).toBeNull();
    }
    const facilitatorRequestsFromOther = [...fx.facilitator.requests];
    expect(bodies).toEqual(Array(4).fill({ error: "not_found" }));
    expect(ownersAuthorizationOnOtherOrder.status).toBe(403);
    expect(await ownersAuthorizationOnOtherOrder.json()).toEqual({ error: "unexpected_payer" });
    expect(facilitatorRequestsFromOther).toEqual([]);
    expect(ownOrderAsOther.status).toBe(402);
    expect(await dbState(orderId)).toEqual(ownerBefore);
    expect(await dbState(otherOrder)).toMatchObject({ order_state: "AWAITING_PAYMENT", payments: 0, outbox: 0 });

    // The owner recovers with its credential and journaled authorization.
    const ownerRecovery = await submit(owner, orderId, (await readJournal(journal)).paymentSignatureHeader);
    const ownerStatus = await naiveRecoveryRead(owner, orderId);
    expect(ownerRecovery.status).toBe(202);
    expect(owner.buyer.http.getPaymentSettleResponse(name => ownerRecovery.headers.get(name)).success).toBe(true);
    expect(ownerStatus.status).toBe(202);
    expect(ownerStatus.headers.get("PAYMENT-REQUIRED")).toBeNull();
    expect(settleRequests()).toBe(0);
    expect(owner.buyer.authorizationsCreated()).toBe(1);
    expect(await dbState(orderId)).toMatchObject({ order_state: "QUEUED", payments: 1, outbox: 1 });
    evidence.record("credential_gate_other_buyer", {
      otherBuyerStatusRead: statusAsOther.status,
      otherBuyerResendOfOwnersAuthorization: resendAsOther.status,
      otherBuyerNonexistentOrder: missingAsOther.status,
      otherBuyerMalformedOrderId: malformedAsOther.status,
      otherBuyerOwnUnpaidOrder: ownOrderAsOther.status,
      ownersAuthorizationOnOtherBuyersOrder: ownersAuthorizationOnOtherOrder.status,
      facilitatorRequestsFromOtherBuyer: facilitatorRequestsFromOther.length,
      ownerRecoveryStatus: ownerRecovery.status,
      ownerStatusRead: ownerStatus.status,
      settleRequestsDuringOwnerRecovery: settleRequests(),
      ownerAuthorizationsCreated: owner.buyer.authorizationsCreated(),
      ownerOrderAfter: await dbState(orderId),
    });
  });

  it("commits the binding before settle dispatch and admission only after a confirmed settle", async () => {
    const session = await createSession();
    const { buyer } = session;
    const orderId = await createOrder(session);
    const { header, journal } = await prepareAuthorization(session, orderId);
    expect((await stat(journal)).mode & 0o777).toBe(0o600);
    coordinator.lifecycle.length = 0;

    const response = await submit(session, orderId, header);
    expect(response.status).toBe(202);
    const receipt = buyer.http.getPaymentSettleResponse(name => response.headers.get(name));
    expect(receipt.success).toBe(true);
    expect(settleProbes).toEqual([{ paymentState: "SUBMITTING", outboxRows: 0 }]);
    expect(coordinator.lifecycle).toEqual([
      "verified",
      "binding_committed",
      "settle_dispatched",
      "settle_confirmed",
      "admission_committed",
      "response:SETTLED",
    ]);
    expect(await dbState(orderId)).toMatchObject({
      order_state: "QUEUED",
      payment_state: "SETTLED",
      has_tx: true,
      payments: 1,
      outbox: 1,
    });
    evidence.record("ordering_happy_path", {
      lifecycle: [...coordinator.lifecycle],
      committedStateSeenByFacilitatorAtSettle: settleProbes.map(p => ({ ...p })),
      responseStatus: response.status,
      receiptDecodedByBuyer: receipt.success,
      journalFileMode: "0600",
      final: await dbState(orderId),
    });
  });

  it("F1 shape: a dropped 202 is recovered by resending the journaled authorization", async () => {
    const session = await createSession();
    const { buyer } = session;
    const orderId = await createOrder(session);
    const { header, journal } = await prepareAuthorization(session, orderId);
    coordinator.faults.dropAfterAdmission = true;
    const lost = await connectionFailure(submit(session, orderId, header));
    coordinator.faults.dropAfterAdmission = false;

    const reloaded = await readJournal(journal);
    const recovered = await submit(session, orderId, reloaded.paymentSignatureHeader);
    const statusResponse = await naiveRecoveryRead(session, orderId);

    expect(recovered.status).toBe(202);
    expect(buyer.http.getPaymentSettleResponse(name => recovered.headers.get(name)).success).toBe(true);
    expect(statusResponse.status).toBe(202);
    expect(statusResponse.headers.get("PAYMENT-REQUIRED")).toBeNull();
    expect(settleRequests()).toBe(1);
    expect(buyer.authorizationsCreated()).toBe(1);
    expect(await dbState(orderId)).toMatchObject({ order_state: "QUEUED", payments: 1, outbox: 1 });
    evidence.record("f1_dropped_response_recovery", {
      firstAttempt: lost.name,
      lifecycle: [...coordinator.lifecycle],
      recoveredStatus: recovered.status,
      unpaidStatusReadStatus: statusResponse.status,
      challengeReissued: statusResponse.headers.get("PAYMENT-REQUIRED") !== null,
      facilitatorSettleRequests: settleRequests(),
      authorizationsCreated: buyer.authorizationsCreated(),
      final: await dbState(orderId),
    });
  });

  it("F2 shape: two concurrent submissions of one authorization settle once", async () => {
    const session = await createSession();
    const { buyer } = session;
    const orderId = await createOrder(session);
    const { header } = await prepareAuthorization(session, orderId);
    coordinator.lifecycle.length = 0;

    const responses = await Promise.all([submit(session, orderId, header), submit(session, orderId, header)]);
    const bodies = await Promise.all(responses.map(r => r.json() as Promise<{ paymentState: string }>));

    expect(responses.map(r => r.status)).toEqual([202, 202]);
    expect(settleRequests()).toBe(1);
    expect(fx.chain.count("writeContract")).toBe(1);
    expect(buyer.authorizationsCreated()).toBe(1);
    expect(await dbState(orderId)).toMatchObject({ order_state: "QUEUED", payments: 1, outbox: 1 });
    evidence.record("f2_concurrent_duplicate", {
      statuses: responses.map(r => r.status),
      paymentStatesReported: bodies.map(b => b.paymentState).sort(),
      lifecycle: [...coordinator.lifecycle].sort(),
      facilitatorVerifyRequests: fx.facilitator.requests.filter(r => r === "verify").length,
      facilitatorSettleRequests: settleRequests(),
      broadcasts: fx.chain.count("writeContract"),
      final: await dbState(orderId),
    });
  });

  it("F2 shape under a forced race: both requests verified, the binding transaction admits one", async () => {
    const session = await createSession();
    const orderId = await createOrder(session);
    const { header } = await prepareAuthorization(session, orderId);
    coordinator.lifecycle.length = 0;

    // Hold every request at the checkpoint until both have verified.
    let arrived = 0;
    let release!: () => void;
    const bothVerified = new Promise<void>(resolve => (release = resolve));
    coordinator.faults.beforeBinding = async () => {
      arrived += 1;
      if (arrived === 2) release();
      await bothVerified;
    };

    const responses = await Promise.all([submit(session, orderId, header), submit(session, orderId, header)]);
    const bodies = await Promise.all(responses.map(r => r.json() as Promise<{ paymentState: string }>));

    expect(arrived).toBe(2);
    expect(coordinator.lifecycle.filter(step => step === "verified")).toHaveLength(2);
    expect(coordinator.lifecycle).toContain("lost_binding_race");
    expect(responses.map(r => r.status)).toEqual([202, 202]);
    expect(settleRequests()).toBe(1);
    expect(fx.chain.count("writeContract")).toBe(1);
    expect(await dbState(orderId)).toMatchObject({ order_state: "QUEUED", payments: 1, outbox: 1 });
    evidence.record("f2_forced_binding_race", {
      requestsAtCheckpoint: arrived,
      statuses: responses.map(r => r.status),
      paymentStatesReported: bodies.map(b => b.paymentState).sort(),
      lifecycle: [...coordinator.lifecycle].sort(),
      facilitatorVerifyRequests: fx.facilitator.requests.filter(r => r === "verify").length,
      facilitatorSettleRequests: settleRequests(),
      broadcasts: fx.chain.count("writeContract"),
      final: await dbState(orderId),
    });
  });

  it("refuses to bind one authorization to a second order with identical requirements", async () => {
    const session = await createSession();
    const orderA = await createOrder(session);
    const orderB = await createOrder(session);
    const { header } = await prepareAuthorization(session, orderA);
    expect((await submit(session, orderA, header)).status).toBe(202);

    // The SDK requirement match ignores the resource URL, so the payload matches order B too.
    const payload = decodePaymentSignatureHeader(header);
    const sdkMatchesOrderB = fx.server.findMatchingRequirements([fx.requirements], payload) !== undefined;

    fx.facilitator.requests.length = 0;
    const reuse = await submit(session, orderB, header);
    expect(sdkMatchesOrderB).toBe(true);
    expect(reuse.status).toBe(409);
    expect(await reuse.json()).toEqual({ error: "authorization_bound_elsewhere" });
    expect(fx.facilitator.requests).toEqual([]);
    expect(await dbState(orderB)).toMatchObject({ order_state: "AWAITING_PAYMENT", payments: 0, outbox: 0 });
    evidence.record("authorization_reuse_other_order", {
      sdkRequirementMatchAcceptsOtherOrder: sdkMatchesOrderB,
      status: reuse.status,
      facilitatorRequestsForReuse: [...fx.facilitator.requests],
      orderB: await dbState(orderB),
    });
  });

  it("keeps settlement_pending unresolved, admits nothing, and never re-challenges", async () => {
    const session = await createSession();
    const { buyer } = session;
    const orderId = await createOrder(session);
    const { header, journal } = await prepareAuthorization(session, orderId);
    fx.chain.settleMode = "receipt-timeout";

    const first = await submit(session, orderId, header);
    const firstBody = (await first.json()) as { paymentState: string };
    const afterFirst = settleRequests();
    const retried = await submit(session, orderId, (await readJournal(journal)).paymentSignatureHeader);
    const statusResponse = await naiveRecoveryRead(session, orderId);

    expect(first.status).toBe(202);
    expect(firstBody.paymentState).toBe("UNRESOLVED");
    expect(first.headers.get("PAYMENT-REQUIRED")).toBeNull();
    expect(retried.status).toBe(202);
    expect(statusResponse.headers.get("PAYMENT-REQUIRED")).toBeNull();
    expect(settleRequests()).toBe(afterFirst);
    expect(buyer.authorizationsCreated()).toBe(1);
    expect(await dbState(orderId)).toMatchObject({
      order_state: "PAYMENT_UNRESOLVED",
      payment_state: "UNRESOLVED",
      has_tx: true,
      outbox: 0,
    });
    evidence.record("settlement_pending_unresolved", {
      firstStatus: first.status,
      paymentState: firstBody.paymentState,
      challengeReissued: first.headers.get("PAYMENT-REQUIRED") !== null || statusResponse.headers.get("PAYMENT-REQUIRED") !== null,
      facilitatorSettleRequestsIncludingSdkRetry: afterFirst,
      settleRequestsCausedByBuyerRetry: settleRequests() - afterFirst,
      authorizationsCreated: buyer.authorizationsCreated(),
      lifecycle: [...coordinator.lifecycle],
      final: await dbState(orderId),
    });
  });

  it("keeps a facilitator timeout unresolved even though the transfer happened", async () => {
    const session = await createSession();
    const orderId = await createOrder(session);
    const { header } = await prepareAuthorization(session, orderId);
    fx.facilitator.settleDelayMs = 3_000;

    const response = await submit(session, orderId, header);
    const body = (await response.json()) as { paymentState: string };
    const payload = decodePaymentSignatureHeader(header);
    const auth = (payload.payload as { authorization: { from: string; nonce: string } }).authorization;

    const transferHappened = fx.chain.isConsumed(auth.from, auth.nonce);
    expect(body.paymentState).toBe("UNRESOLVED");
    expect(transferHappened).toBe(true);
    expect(await dbState(orderId)).toMatchObject({ payment_state: "UNRESOLVED", has_tx: false, outbox: 0 });
    const { rows } = await pool.query("SELECT error_code FROM m0_boundary.payments WHERE order_id = $1", [orderId]);
    evidence.record("facilitator_timeout_unresolved", {
      paymentState: body.paymentState,
      errorCode: rows[0].error_code,
      transferHappenedOnStubChain: transferHappened,
      txHashKnownToApplication: false,
      final: await dbState(orderId),
    });
  });

  it("a crash between binding and dispatch leaves SUBMITTING and a resend does not dispatch", async () => {
    const session = await createSession();
    const orderId = await createOrder(session);
    const { header, journal } = await prepareAuthorization(session, orderId);
    coordinator.faults.crashAfterBinding = true;
    const crashed = await connectionFailure(submit(session, orderId, header));
    coordinator.faults.crashAfterBinding = false;

    const resent = await submit(session, orderId, (await readJournal(journal)).paymentSignatureHeader);
    const body = (await resent.json()) as { paymentState: string };
    const payload = decodePaymentSignatureHeader(header);
    const auth = (payload.payload as { authorization: { from: string; nonce: string } }).authorization;

    const consumed = fx.chain.isConsumed(auth.from, auth.nonce);
    expect(body.paymentState).toBe("SUBMITTING");
    expect(settleRequests()).toBe(0);
    expect(consumed).toBe(false);
    expect(await dbState(orderId)).toMatchObject({ payment_state: "SUBMITTING", outbox: 0 });
    evidence.record("crash_after_binding", {
      firstAttempt: crashed.name,
      resentPaymentState: body.paymentState,
      facilitatorSettleRequests: settleRequests(),
      authorizationConsumedOnStubChain: consumed,
      lifecycle: [...coordinator.lifecycle],
      final: await dbState(orderId),
    });
  });
});
