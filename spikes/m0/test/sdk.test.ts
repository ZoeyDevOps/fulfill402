// M0 / F402-001: official x402 SDK lifecycle against the exact installed packages.
// Chain access is the StubChain (see src/chain-stub.ts); nothing here is chain evidence.
import { readFileSync } from "node:fs";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  FacilitatorTimeoutError,
  HTTPFacilitatorClient,
  decodePaymentResponseHeader,
  decodePaymentSignatureHeader,
  encodePaymentRequiredHeader,
  encodePaymentResponseHeader,
} from "@x402/core/http";
import { x402ResourceServer } from "@x402/core/server";
import type { PaymentPayload, PaymentRequired, SettleResponse } from "@x402/core/types";
import { ExactEvmScheme as ExactEvmServerScheme } from "@x402/evm/exact/server";
import { paymentMiddleware } from "@x402/express";
import { wrapFetchWithPayment } from "@x402/fetch";
import { getAddress, verifyTypedData } from "viem";
import {
  BASE_MAINNET,
  BASE_SEPOLIA,
  BASE_SEPOLIA_CHAIN_ID,
  BASE_SEPOLIA_USDC,
  MAX_TIMEOUT_SECONDS,
  PRICE_ATOMIC,
  USDC_EIP712_DOMAIN,
} from "../src/constants.ts";
import { createEvidenceLog } from "../src/evidence.ts";
import { listen } from "../src/http-util.ts";
import { createBuyer, createX402Fixture, throwawayAddress, type X402Fixture } from "../src/x402-fixture.ts";

const evidence = createEvidenceLog("sdk");
/** name@version as installed, read from the package's own manifest (not every package exports it). */
function installedVersion(name: string): string {
  const manifest = new URL(`../node_modules/${name}/package.json`, import.meta.url);
  const { version } = JSON.parse(readFileSync(manifest, "utf8")) as { version: string };
  return `${name}@${version}`;
}
let fx: X402Fixture;
let paymentRequired: PaymentRequired;

type Authorization = {
  from: `0x${string}`;
  to: `0x${string}`;
  value: string;
  validAfter: string;
  validBefore: string;
  nonce: `0x${string}`;
};

function authorizationOf(payload: PaymentPayload): Authorization {
  return (payload.payload as { authorization: Authorization }).authorization;
}

beforeAll(async () => {
  fx = await createX402Fixture();
  paymentRequired = await fx.server.createPaymentRequiredResponse(
    [fx.requirements],
    {
      url: "http://127.0.0.1/api/orders/00000000-0000-4000-8000-000000000001/purchase",
      description: "Fulfill402 M0 spike",
      mimeType: "application/json",
    },
    "Payment required",
  );
});

afterAll(async () => {
  await fx.close();
  evidence.flush({
    packages: ["@x402/core", "@x402/evm", "@x402/fetch", "@x402/express", "viem"].map(installedVersion),
    chainBoundary: "StubChain (synthetic; not chain evidence)",
  });
});

beforeEach(() => {
  fx.hookLog.length = 0;
  fx.chain.calls.length = 0;
  fx.chain.settleMode = "confirm";
  fx.facilitator.requests.length = 0;
  fx.facilitator.settleDelayMs = 0;
});

describe("supported pair and network policy", () => {
  it("initialize() loads exact on eip155:84532 from the facilitator /supported", () => {
    const kind = fx.server.getSupportedKind(2, BASE_SEPOLIA, "exact");
    expect(kind).toMatchObject({ x402Version: 2, scheme: "exact", network: BASE_SEPOLIA });
    expect(fx.server.getSupportedKind(2, BASE_MAINNET, "exact")).toBeUndefined();
    evidence.record("supported_pair", {
      baseSepoliaExactV2: kind !== undefined,
      baseMainnetExactV2: false,
    });
  });

  it("refuses to build requirements for a network the facilitator does not support", async () => {
    const server = new x402ResourceServer(
      new HTTPFacilitatorClient({ url: fx.facilitator.url, timeoutMs: 2_000 }),
    ).register(BASE_MAINNET, new ExactEvmServerScheme());
    await server.initialize();
    await expect(
      server.buildPaymentRequirements({
        scheme: "exact",
        network: BASE_MAINNET,
        payTo: fx.seller,
        price: "$0.01",
      }),
    ).rejects.toThrow(/Facilitator does not support exact on eip155:8453/);
    evidence.record("mainnet_requirements_refused", true);
  });

  it("fails initialization when the facilitator is unreachable", async () => {
    const server = new x402ResourceServer(
      new HTTPFacilitatorClient({ url: "http://127.0.0.1:9", timeoutMs: 1_000 }),
    ).register(BASE_SEPOLIA, new ExactEvmServerScheme());
    await expect(server.initialize()).rejects.toThrow(/no supported payment kinds/);
    evidence.record("unreachable_facilitator_initialize", "throws");
  });

  it("resolves a dollar price to the same Base Sepolia USDC entry from the SDK default table", async () => {
    const [fromDollars] = await fx.server.buildPaymentRequirements({
      scheme: "exact",
      network: BASE_SEPOLIA,
      payTo: fx.seller,
      price: "$0.01",
    });
    expect(fromDollars).toMatchObject({
      amount: PRICE_ATOMIC,
      asset: BASE_SEPOLIA_USDC,
      extra: { ...USDC_EIP712_DOMAIN },
    });
    evidence.record("sdk_default_asset_base_sepolia", {
      asset: fromDollars!.asset,
      amountForDollarCent: fromDollars!.amount,
      eip712Name: String(fromDollars!.extra.name),
      eip712Version: String(fromDollars!.extra.version),
    });
  });
});

describe("402 challenge encoding", () => {
  it("round-trips the v2 PAYMENT-REQUIRED header through the official encoder and client decoder", () => {
    const header = encodePaymentRequiredHeader(paymentRequired);
    const rawJson = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
    expect(rawJson).toEqual(JSON.parse(JSON.stringify(paymentRequired)));

    const buyer = createBuyer();
    const decoded = buyer.http.getPaymentRequiredResponse(name =>
      name.toUpperCase() === "PAYMENT-REQUIRED" ? header : null,
    );
    expect(decoded).toEqual(rawJson);
    expect(decoded.x402Version).toBe(2);
    expect(decoded.accepts).toHaveLength(1);
    const [accept] = decoded.accepts;
    expect(accept).toEqual({
      scheme: "exact",
      network: BASE_SEPOLIA,
      amount: PRICE_ATOMIC,
      asset: BASE_SEPOLIA_USDC,
      payTo: fx.seller,
      maxTimeoutSeconds: MAX_TIMEOUT_SECONDS,
      extra: { ...USDC_EIP712_DOMAIN },
    });
    evidence.record("payment_required_v2", {
      topLevelKeys: Object.keys(rawJson).sort(),
      acceptKeys: Object.keys(accept!).sort(),
      extraKeys: Object.keys(accept!.extra).sort(),
      x402Version: decoded.x402Version,
      paymentFlowOnWire: "paymentFlow" in accept!.extra,
    });
  });
});

describe("authorization creation", () => {
  it("creates one fresh EIP-3009 authorization per createPaymentPayload call", async () => {
    const buyer = createBuyer();
    const signedAt = Math.floor(Date.now() / 1000);
    const first = await buyer.client.createPaymentPayload(paymentRequired);
    const second = await buyer.client.createPaymentPayload(paymentRequired);
    expect(buyer.authorizationsCreated()).toBe(2);

    const a = authorizationOf(first);
    const b = authorizationOf(second);
    expect(a.nonce).not.toBe(b.nonce);
    expect(first.x402Version).toBe(2);
    expect(first.accepted).toEqual(fx.requirements);
    expect(getAddress(a.from)).toBe(buyer.address);
    expect(getAddress(a.to)).toBe(fx.seller);
    expect(a.value).toBe(PRICE_ATOMIC);
    expect(a.validAfter).toBe("0");
    const lifetime = Number(a.validBefore) - signedAt;
    expect(lifetime).toBeGreaterThanOrEqual(MAX_TIMEOUT_SECONDS);
    expect(lifetime).toBeLessThanOrEqual(MAX_TIMEOUT_SECONDS + 2);

    // Independent check with viem: the signature is EIP-712 TransferWithAuthorization
    // over the Base Sepolia USDC domain.
    const signature = (first.payload as { signature: `0x${string}` }).signature;
    const valid = await verifyTypedData({
      address: buyer.address,
      domain: {
        ...USDC_EIP712_DOMAIN,
        chainId: BASE_SEPOLIA_CHAIN_ID,
        verifyingContract: BASE_SEPOLIA_USDC,
      },
      types: {
        TransferWithAuthorization: [
          { name: "from", type: "address" },
          { name: "to", type: "address" },
          { name: "value", type: "uint256" },
          { name: "validAfter", type: "uint256" },
          { name: "validBefore", type: "uint256" },
          { name: "nonce", type: "bytes32" },
        ],
      },
      primaryType: "TransferWithAuthorization",
      message: {
        from: a.from,
        to: a.to,
        value: BigInt(a.value),
        validAfter: BigInt(a.validAfter),
        validBefore: BigInt(a.validBefore),
        nonce: a.nonce,
      },
      signature,
    });
    expect(valid).toBe(true);

    const headers = buyer.http.encodePaymentSignatureHeader(first);
    expect(Object.keys(headers)).toEqual(["PAYMENT-SIGNATURE"]);
    expect(decodePaymentSignatureHeader(headers["PAYMENT-SIGNATURE"]!)).toEqual(first);

    evidence.record("authorization_creation", {
      payloadKeys: Object.keys(first).sort(),
      authorizationKeys: Object.keys(a).sort(),
      signatureBytes: (signature.length - 2) / 2,
      validAfter: a.validAfter,
      validBeforeMinusSignTimeSeconds: lifetime,
      distinctNoncesForTwoCalls: a.nonce !== b.nonce,
      independentViemSignatureCheck: valid,
      headerNames: Object.keys(headers),
    });
  });
});

describe("verification and settlement are separate", () => {
  it("verifyPayment reads chain state through the facilitator but never submits", async () => {
    const buyer = createBuyer();
    const payload = await buyer.client.createPaymentPayload(paymentRequired);
    const result = await fx.server.verifyPayment(payload, fx.requirements);

    expect(result.isValid).toBe(true);
    expect(getAddress(result.payer!)).toBe(buyer.address);
    expect(fx.facilitator.requests).toEqual(["verify"]);
    expect(fx.hookLog).toEqual(["beforeVerify", "afterVerify"]);
    expect(fx.chain.count("writeContract")).toBe(0);
    expect(fx.chain.isConsumed(buyer.address, authorizationOf(payload).nonce)).toBe(false);
    evidence.record("verify_only", {
      isValid: result.isValid,
      facilitatorRequests: [...fx.facilitator.requests],
      hookOrder: [...fx.hookLog],
      chainCallsDuringVerify: [...fx.chain.calls],
      transfersSubmitted: fx.chain.count("writeContract"),
    });
  });

  it("verifyPayment rejects payloads that do not satisfy the requirements", async () => {
    const buyer = createBuyer();
    const payload = await buyer.client.createPaymentPayload(paymentRequired);

    const otherSeller = { ...fx.requirements, payTo: throwawayAddress() };
    const wrongRecipient = await fx.server.verifyPayment(payload, otherSeller);

    const forged = structuredClone(payload);
    authorizationOf(forged).from = createBuyer().address;
    const wrongSigner = await fx.server.verifyPayment(forged, fx.requirements);

    const shortLived = { ...fx.requirements, maxTimeoutSeconds: 1 };
    const expiring = await buyer.client.createPaymentPayload({
      ...paymentRequired,
      accepts: [shortLived],
    });
    const expired = await fx.server.verifyPayment(expiring, shortLived);

    const otherAmount = { ...fx.requirements, amount: "20000" };
    const unmatched = fx.server.findMatchingRequirements([otherAmount], payload);

    expect(wrongRecipient.isValid).toBe(false);
    expect(wrongSigner.isValid).toBe(false);
    expect(expired.isValid).toBe(false);
    expect(unmatched).toBeUndefined();
    expect(fx.chain.count("writeContract")).toBe(0);
    evidence.record("verify_rejections", {
      wrongRecipient: wrongRecipient.invalidReason ?? null,
      wrongSigner: wrongSigner.invalidReason ?? null,
      validBeforeTooSoon: expired.invalidReason ?? null,
      differentAmountMatchesRequirements: unmatched !== undefined,
    });
  });

  it("settlePayment is a distinct call; the receipt header decodes on a 202 response", async () => {
    const buyer = createBuyer();
    const payload = await buyer.client.createPaymentPayload(paymentRequired);
    await fx.server.verifyPayment(payload, fx.requirements);
    expect(fx.chain.isConsumed(buyer.address, authorizationOf(payload).nonce)).toBe(false);

    fx.hookLog.length = 0;
    fx.chain.calls.length = 0;
    const settled = await fx.server.settlePayment(payload, fx.requirements);
    expect(settled.success).toBe(true);
    expect(settled.network).toBe(BASE_SEPOLIA);
    expect(getAddress(settled.payer!)).toBe(buyer.address);
    expect(fx.hookLog).toEqual(["beforeSettle", "afterSettle"]);
    expect(fx.chain.isConsumed(buyer.address, authorizationOf(payload).nonce)).toBe(true);

    const header = encodePaymentResponseHeader(settled);
    const response = new Response(JSON.stringify({ orderId: "spike" }), {
      status: 202,
      headers: { "content-type": "application/json", "PAYMENT-RESPONSE": header },
    });
    const parsed = await buyer.http.processResponse(response);
    expect(parsed.status).toBe(202);
    expect(parsed.paymentStatus).toBe("settled");
    expect(decodePaymentResponseHeader(header)).toEqual(settled);

    evidence.record("settle_and_receipt", {
      success: settled.success,
      settleResponseKeys: Object.keys(settled).sort(),
      hookOrder: [...fx.hookLog],
      chainCallsDuringSettle: [...fx.chain.calls],
      clientParsedStatus: parsed.status,
      clientPaymentStatus: parsed.paymentStatus,
    });
  });

  it("a repeated settle of a consumed authorization fails without a second transfer", async () => {
    const buyer = createBuyer();
    const payload = await buyer.client.createPaymentPayload(paymentRequired);
    const first = await fx.server.settlePayment(payload, fx.requirements);
    const second = await fx.server.settlePayment(payload, fx.requirements);
    expect(first.success).toBe(true);
    expect(second.success).toBe(false);
    // The authorization was consumed exactly once, so a failed second settle is
    // evidence of a prior settlement, not of non-payment.
    evidence.record("repeated_settle_same_payload", {
      firstSuccess: first.success,
      secondSuccess: second.success,
      secondErrorReason: second.errorReason ?? null,
      authorizationConsumed: fx.chain.isConsumed(buyer.address, authorizationOf(payload).nonce),
    });
  });

  it("a receipt timeout returns settlement_pending after one automatic identical retry", async () => {
    const buyer = createBuyer();
    const payload = await buyer.client.createPaymentPayload(paymentRequired);
    fx.chain.settleMode = "receipt-timeout";
    const result = await fx.server.settlePayment(payload, fx.requirements);

    expect(result.success).toBe(false);
    expect(result.errorReason).toBe("settlement_pending");
    expect(result.transaction).toMatch(/^0x[0-9a-f]{64}$/);
    expect(fx.facilitator.requests.filter(r => r === "settle")).toHaveLength(2);
    expect(fx.chain.count("writeContract")).toBe(1);
    expect(fx.chain.count("waitForTransactionReceipt")).toBe(2);
    evidence.record("settlement_pending", {
      returnedNotThrown: true,
      errorReason: result.errorReason ?? null,
      transactionHashPresent: result.transaction.length === 66,
      facilitatorSettleRequests: fx.facilitator.requests.filter(r => r === "settle").length,
      broadcasts: fx.chain.count("writeContract"),
      receiptWaits: fx.chain.count("waitForTransactionReceipt"),
      hookOrder: [...fx.hookLog],
    });
  });

  it("a facilitator HTTP timeout on settle throws even though the transfer happened", async () => {
    const buyer = createBuyer();
    const payload = await buyer.client.createPaymentPayload(paymentRequired);
    fx.facilitator.settleDelayMs = 3_000;
    const error = await fx.server.settlePayment(payload, fx.requirements).catch(e => e);
    expect(error).toBeInstanceOf(FacilitatorTimeoutError);
    expect((error as FacilitatorTimeoutError).operation).toBe("settle");
    expect(fx.chain.isConsumed(buyer.address, authorizationOf(payload).nonce)).toBe(true);
    evidence.record("facilitator_settle_timeout", {
      thrown: (error as Error).name,
      operation: (error as FacilitatorTimeoutError).operation,
      clientTimeoutMs: 2_000,
      transferHappenedAnyway: true,
    });
  });
});

describe("@x402/fetch convenience wrapper", () => {
  let mode: "accept202" | "drop" | "reject402" | "recoveredStatus" = "accept202";
  const noncesSeen = new Set<string>();
  let shop: Awaited<ReturnType<typeof listen>>;

  beforeAll(async () => {
    const app = express();
    app.post("/purchase", (req, res) => {
      const signature = req.header("PAYMENT-SIGNATURE");
      if (!signature) {
        if (mode === "recoveredStatus") {
          res.status(202).json({ paymentState: "SETTLED", executionState: "QUEUED" });
          return;
        }
        res.status(402).set("PAYMENT-REQUIRED", encodePaymentRequiredHeader(paymentRequired)).json({});
        return;
      }
      const payload = decodePaymentSignatureHeader(signature);
      noncesSeen.add(authorizationOf(payload).nonce);
      if (mode === "drop") {
        req.socket.destroy();
        return;
      }
      if (mode === "reject402") {
        res.status(402).set("PAYMENT-REQUIRED", encodePaymentRequiredHeader(paymentRequired)).json({});
        return;
      }
      const receipt: SettleResponse = {
        success: true,
        transaction: `0x${"0".repeat(60)}f402`,
        network: BASE_SEPOLIA,
        payer: authorizationOf(payload).from,
      };
      res.status(202).set("PAYMENT-RESPONSE", encodePaymentResponseHeader(receipt)).json({ orderId: "spike" });
    });
    shop = await listen(app);
  });

  afterAll(async () => {
    await shop.close();
  });

  beforeEach(() => noncesSeen.clear());

  it("passes a 202 through unchanged after one authorization", async () => {
    mode = "accept202";
    const buyer = createBuyer();
    const response = await wrapFetchWithPayment(fetch, buyer.client)(`${shop.url}/purchase`, { method: "POST" });
    expect(response.status).toBe(202);
    expect(buyer.authorizationsCreated()).toBe(1);
    const receipt = buyer.http.getPaymentSettleResponse(name => response.headers.get(name));
    expect(receipt.success).toBe(true);
    evidence.record("fetch_wrapper_202", {
      status: response.status,
      authorizationsCreated: buyer.authorizationsCreated(),
      receiptDecoded: receipt.success,
    });
  });

  it("loses the signed payload on a dropped response and signs a new nonce on retry", async () => {
    mode = "drop";
    const buyer = createBuyer();
    const pay = wrapFetchWithPayment(fetch, buyer.client);
    const firstError = await pay(`${shop.url}/purchase`, { method: "POST" }).catch(e => e);
    expect(firstError).toBeInstanceOf(Error);
    expect(buyer.authorizationsCreated()).toBe(1);
    // The wrapper does not return the payload it created, so a caller cannot resend it.
    await pay(`${shop.url}/purchase`, { method: "POST" }).catch(() => undefined);
    expect(buyer.authorizationsCreated()).toBe(2);
    expect(noncesSeen.size).toBe(2);
    evidence.record("fetch_wrapper_dropped_response", {
      firstCall: (firstError as Error).name,
      authorizationsAfterNaiveRetry: buyer.authorizationsCreated(),
      distinctNoncesReceivedByServer: noncesSeen.size,
    });
  });

  it("returns a 402 answer to a paid request without retrying, then re-signs on the next call", async () => {
    mode = "reject402";
    const buyer = createBuyer();
    const pay = wrapFetchWithPayment(fetch, buyer.client);
    const response = await pay(`${shop.url}/purchase`, { method: "POST" });
    expect(response.status).toBe(402);
    const afterFirstCall = buyer.authorizationsCreated();
    expect(afterFirstCall).toBe(1);
    await pay(`${shop.url}/purchase`, { method: "POST" });
    expect(buyer.authorizationsCreated()).toBe(2);
    evidence.record("fetch_wrapper_paid_request_402", {
      firstCallStatus: response.status,
      authorizationsAfterFirstCall: afterFirstCall,
      authorizationsAfterSecondCall: buyer.authorizationsCreated(),
    });
  });

  it("does not sign when the unpaid request is answered with a recovered order status", async () => {
    mode = "recoveredStatus";
    const buyer = createBuyer();
    const response = await wrapFetchWithPayment(fetch, buyer.client)(`${shop.url}/purchase`, { method: "POST" });
    expect(response.status).toBe(202);
    expect(buyer.authorizationsCreated()).toBe(0);
    evidence.record("fetch_wrapper_recovered_status", {
      status: response.status,
      authorizationsCreated: buyer.authorizationsCreated(),
    });
  });
});

describe("@x402/express middleware ordering", () => {
  it("runs the route handler after verify and before settle, even when settlement then fails", async () => {
    let handlerRuns = 0;
    const handlerSawConsumedAuthorization: boolean[] = [];
    let lastPayload: PaymentPayload | undefined;
    fx.server.onAfterVerify(async ctx => {
      lastPayload = ctx.paymentPayload as PaymentPayload;
    });

    const app = express();
    app.use(
      paymentMiddleware(
        {
          "POST /paid": {
            accepts: {
              scheme: "exact",
              network: BASE_SEPOLIA,
              payTo: fx.seller,
              price: { amount: PRICE_ATOMIC, asset: BASE_SEPOLIA_USDC, extra: { ...USDC_EIP712_DOMAIN } },
              maxTimeoutSeconds: MAX_TIMEOUT_SECONDS,
            },
            description: "middleware ordering probe",
          },
        },
        fx.server,
      ),
    );
    app.post("/paid", (_req, res) => {
      fx.hookLog.push("handler");
      handlerRuns += 1;
      const auth = authorizationOf(lastPayload!);
      handlerSawConsumedAuthorization.push(fx.chain.isConsumed(auth.from, auth.nonce));
      res.status(200).json({ admitted: true });
    });
    const server = await listen(app);

    try {
      const buyer = createBuyer();
      const pay = wrapFetchWithPayment(fetch, buyer.client);

      const ok = await pay(`${server.url}/paid`, { method: "POST" });
      const okOrder = [...fx.hookLog];
      fx.hookLog.length = 0;

      fx.chain.settleMode = "broadcast-throws";
      const failed = await pay(`${server.url}/paid`, { method: "POST" });
      const failedOrder = [...fx.hookLog];

      expect(ok.status).toBe(200);
      expect(okOrder).toEqual(["beforeVerify", "afterVerify", "handler", "beforeSettle", "afterSettle"]);
      expect(handlerSawConsumedAuthorization[0]).toBe(false);
      expect(handlerRuns).toBe(2);
      expect(failed.status).toBe(402);
      expect(failedOrder.slice(0, 4)).toEqual(["beforeVerify", "afterVerify", "handler", "beforeSettle"]);
      expect(failedOrder).toContain("settleFailure");

      evidence.record("express_middleware_ordering", {
        successfulRequestOrder: okOrder,
        handlerRanBeforeAuthorizationConsumed: handlerSawConsumedAuthorization[0] === false,
        failedSettlement: {
          clientStatus: failed.status,
          order: failedOrder,
          handlerRanAnyway: handlerRuns === 2,
        },
      });
    } finally {
      await server.close();
    }
  });
});
