// M0 evidence guard. Every value below is a fixed dummy built for this test;
// none is a real key, signature, credential, or payment.
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  encodePaymentRequiredHeader,
  encodePaymentResponseHeader,
  encodePaymentSignatureHeader,
} from "@x402/core/http";
import { BUYER_TOKEN_PREFIX } from "../src/boundary-coordinator.ts";
import {
  BASE_SEPOLIA,
  BASE_SEPOLIA_USDC,
  MAX_TIMEOUT_SECONDS,
  PRICE_ATOMIC,
  USDC_EIP712_DOMAIN,
} from "../src/constants.ts";
import { assertEvidenceSafe, createEvidenceLog } from "../src/evidence.ts";

const DUMMY_PRIVATE_KEY = `0x${"ab".repeat(32)}`;
const DUMMY_SIGNATURE = `0x${"cd".repeat(65)}`;
const DUMMY_NONCE = `0x${"ef".repeat(32)}`;
const DUMMY_PAYER = `0x${"12".repeat(20)}`;
const DUMMY_PAYEE = `0x${"34".repeat(20)}`;
const DUMMY_BEARER_TOKEN = `${BUYER_TOKEN_PREFIX}${"07".repeat(32)}`;
const DUMMY_OPAQUE_TOKEN = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 37 + 11) % 256)).toString("base64url");

const dummyRequirements = {
  scheme: "exact",
  network: BASE_SEPOLIA,
  asset: BASE_SEPOLIA_USDC,
  amount: PRICE_ATOMIC,
  payTo: DUMMY_PAYEE,
  maxTimeoutSeconds: MAX_TIMEOUT_SECONDS,
  extra: { ...USDC_EIP712_DOMAIN },
} as const;
const DUMMY_PAYMENT_SIGNATURE_HEADER = encodePaymentSignatureHeader({
  x402Version: 2,
  accepted: dummyRequirements,
  payload: {
    signature: DUMMY_SIGNATURE,
    authorization: { from: DUMMY_PAYER, to: DUMMY_PAYEE, value: PRICE_ATOMIC, validAfter: "0", validBefore: "1792412000", nonce: DUMMY_NONCE },
  },
});
const DUMMY_PAYMENT_REQUIRED_HEADER = encodePaymentRequiredHeader({
  x402Version: 2,
  resource: { url: "http://127.0.0.1/orders/dummy/purchase" },
  accepts: [dummyRequirements],
});
const DUMMY_PAYMENT_RESPONSE_HEADER = encodePaymentResponseHeader({
  success: true,
  transaction: DUMMY_NONCE,
  network: BASE_SEPOLIA,
  payer: DUMMY_PAYER,
});

const HEX = "hex run of 32 or more digits";
const TOO_LONG = "string longer than 160 characters";
// Deterministic rules fire on the format alone; "base64-like run" is the heuristic.
const FORBIDDEN: [string, string, string][] = [
  ["a private-key-shaped hex with 0x", DUMMY_PRIVATE_KEY, HEX],
  ["a private-key-shaped hex without 0x", DUMMY_PRIVATE_KEY.slice(2), HEX],
  ["a private-key-shaped hex, uppercase", DUMMY_PRIVATE_KEY.slice(2).toUpperCase(), HEX],
  ["a private-key-shaped hex inside prose", `restored key ${DUMMY_PRIVATE_KEY} from journal`, HEX],
  ["a 65-byte signature", DUMMY_SIGNATURE, HEX],
  ["a 32-byte nonce or transaction hash", DUMMY_NONCE, HEX],
  ["an address that is not a named public constant", DUMMY_PAYER, HEX],
  ["an encoded PAYMENT-SIGNATURE header", DUMMY_PAYMENT_SIGNATURE_HEADER, TOO_LONG],
  ["an encoded PAYMENT-REQUIRED header", DUMMY_PAYMENT_REQUIRED_HEADER, TOO_LONG],
  ["an encoded PAYMENT-RESPONSE header", DUMMY_PAYMENT_RESPONSE_HEADER, TOO_LONG],
  ["a buyer bearer token", DUMMY_BEARER_TOKEN, HEX],
  ["a buyer token prefix with a short suffix", `${BUYER_TOKEN_PREFIX}0707`, "buyer bearer token"],
  ["an Authorization value", `Bearer ${DUMMY_BEARER_TOKEN}`, HEX],
  ["a Bearer value with an opaque token", `Bearer ${DUMMY_OPAQUE_TOKEN.slice(0, 10)}`, "Bearer credential"],
  ["a database URL with password", "postgres://fulfill402_m0:dummy-password@127.0.0.1:54317/fulfill402_m0", "URL with credentials"],
  ["a PEM private key header", "-----BEGIN PRIVATE KEY-----", "PEM block"],
  ["the first 100 characters of an encoded PAYMENT-SIGNATURE header (heuristic)", DUMMY_PAYMENT_SIGNATURE_HEADER.slice(0, 100), "base64-like run"],
  ["an opaque base64url token (heuristic)", DUMMY_OPAQUE_TOKEN, "base64-like run"],
  ["private-key-shaped hex with a zero-width space inside", `${DUMMY_PRIVATE_KEY.slice(0, 20)}\u200b${DUMMY_PRIVATE_KEY.slice(20)}`, "control or invisible character"],
];

describe("evidence guard rejects the secret formats the spike handles", () => {
  it.each(FORBIDDEN)("rejects %s at the top level and nested in objects and arrays", (_label, secret, reason) => {
    const placements: unknown[] = [
      secret,
      { value: secret },
      [1, "SETTLED", secret],
      { outer: { inner: [{ deeper: [secret] }] } },
    ];
    for (const placement of placements) {
      let message = "";
      expect(() => {
        try {
          assertEvidenceSafe(placement, "case");
        } catch (error) {
          message = (error as Error).message;
          throw error;
        }
      }).toThrow(/^evidence case/);
      expect(message.endsWith(`: ${reason}`), message).toBe(true);
      // The error names the location and rule but never repeats the value.
      expect(message).not.toContain(secret);
      expect(message).not.toContain(secret.slice(0, 20));
    }
  });

  it("reports the nested path of the rejected value", () => {
    expect(() => assertEvidenceSafe({ outer: { inner: [{ deeper: [DUMMY_PRIVATE_KEY] }] } }, "case")).toThrow(
      "evidence case.outer.inner[0].deeper[0]: hex run of 32 or more digits",
    );
  });

  it("rejects secret-shaped and non-identifier field names without echoing them", () => {
    for (const key of [DUMMY_PRIVATE_KEY, `a${DUMMY_PRIVATE_KEY.slice(2)}`, DUMMY_BEARER_TOKEN, "has space", "@x402/core", "key123456"]) {
      let message = "";
      try {
        assertEvidenceSafe({ nested: { [key]: 1 } }, "case");
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message, key).toMatch(/^evidence case\.nested\.<field>: /);
      expect(message).not.toContain(key);
    }
  });

  it("rejects values that are not plain JSON, including key material held in buffers", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const withToJSON = Object.assign(["verified"], { toJSON: () => [DUMMY_PRIVATE_KEY] });
    class JsonArray extends Array<string> {
      toJSON() {
        return DUMMY_PRIVATE_KEY;
      }
    }
    const subclassed = JsonArray.from(["verified"]);
    const sparse = ["SETTLED"];
    sparse[3] = "QUEUED";
    const keyBytes = Buffer.from(DUMMY_PRIVATE_KEY.slice(2), "hex");
    const cases: [string, unknown][] = [
      ["array with its own toJSON", withToJSON],
      ["Array subclass with toJSON", subclassed],
      ["sparse array", sparse],
      ["key bytes as a number array (heuristic)", Array.from(keyBytes)],
      ["Buffer JSON form (heuristic)", keyBytes.toJSON()],
      ["Buffer", Buffer.from(DUMMY_PRIVATE_KEY.slice(2), "hex")],
      ["Uint8Array", new Uint8Array(32).fill(7)],
      ["Date", new Date(0)],
      ["Map", new Map([["k", "v"]])],
      ["NaN", Number.NaN],
      ["Infinity", Number.POSITIVE_INFINITY],
      ["undefined", undefined],
      ["bigint", 10n],
      ["function", () => undefined],
      ["cyclic object", cyclic],
    ];
    for (const [label, value] of cases) {
      expect(() => assertEvidenceSafe({ value }, "case"), label).toThrow(/^evidence case/);
    }
  });
});

describe("evidence guard accepts ordinary evidence", () => {
  it("accepts counts, booleans, states, reasons, versions, timestamps, timings, and named public constants", () => {
    const ordinary = {
      requests: 72,
      killToReclaimMs: 15744,
      ratio: 1.5,
      zero: 0,
      negative: -1,
      meetsRecoveryTarget: true,
      txHashKnownToApplication: false,
      lastError: null,
      paymentState: "SETTLED",
      orderStates: ["AWAITING_PAYMENT", "PAYMENT_UNRESOLVED", "QUEUED"],
      reasons: [
        "invalid_exact_evm_nonce_already_used",
        "invalid_exact_evm_payload_authorization_valid_before",
        "settlement_pending",
      ],
      lifecycle: ["response:SETTLED", "fault:drop_after_admission", "rejected:unauthorized", "stale_completion_rejected@1"],
      checks: ["f1_dropped_response_recovery", "kill_and_recover:tuned-heartbeat:1", "default-supervision-heartbeat"],
      errors: ["TypeError", "FacilitatorTimeoutError"],
      versions: ["17.11", "v24.22.0", "@x402/core@2.28.0", "linux-x64"],
      recordedAt: "2026-10-19T12:14:16.756Z",
      description: "StubChain (synthetic; not chain evidence)",
      distinctResponses: ['401:{"error":"unauthorized"}'],
      headerNames: ["PAYMENT-SIGNATURE", "PAYMENT-RESPONSE"],
      gapsBetweenAttemptsMs: [1491, 1502],
      asset: BASE_SEPOLIA_USDC,
      final: { order_state: "QUEUED", payment_state: "SETTLED", has_tx: true, queue_retry_count: 1 },
      resultSha256MatchesFixture: true,
      facilitatorSettleRequestsIncludingSdkRetry: 2,
      eip712Name: "USDC",
    };
    expect(() => assertEvidenceSafe(ordinary, "case")).not.toThrow();
  });

  it("accepts the evidence files committed under docs/evidence/m0", () => {
    const dir = new URL("../../../docs/evidence/m0/", import.meta.url);
    for (const suite of ["sdk", "boundary", "queue"]) {
      const document = JSON.parse(readFileSync(new URL(`${suite}.json`, dir), "utf8"));
      expect(() => assertEvidenceSafe(document, suite), suite).not.toThrow();
    }
  });
});

describe("evidence log", () => {
  const savedDir = process.env.M0_EVIDENCE_DIR;
  let dir: string | undefined;

  afterEach(async () => {
    if (savedDir === undefined) delete process.env.M0_EVIDENCE_DIR;
    else process.env.M0_EVIDENCE_DIR = savedDir;
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("refuses an unsafe record and an unsafe check name, and keeps the safe entries", async () => {
    dir = await mkdtemp(join(tmpdir(), "fulfill402-m0-evidence-"));
    process.env.M0_EVIDENCE_DIR = dir;
    const log = createEvidenceLog("guard-test");
    log.record("safe_check", { count: 1, state: "SETTLED" });
    expect(() => log.record("unsafe_check", { nested: [{ header: DUMMY_PAYMENT_SIGNATURE_HEADER }] })).toThrow(
      /^evidence unsafe_check\.nested\[0\]\.header: /,
    );
    expect(() => log.record(DUMMY_BEARER_TOKEN, { count: 1 })).toThrow(/^evidence check name: /);
    log.flush({ note: "dummy run" });

    const written = JSON.parse(readFileSync(join(dir, "guard-test.json"), "utf8"));
    expect(written.entries).toEqual([{ check: "safe_check", observed: { count: 1, state: "SETTLED" } }]);
    expect(() => assertEvidenceSafe(written, "written")).not.toThrow();
  });

  it("refuses to flush unsafe extra fields and writes nothing", async () => {
    dir = await mkdtemp(join(tmpdir(), "fulfill402-m0-evidence-"));
    process.env.M0_EVIDENCE_DIR = join(dir, "out");
    const log = createEvidenceLog("guard-test");
    log.record("safe_check", { count: 1 });
    expect(() => log.flush({ signer: DUMMY_PRIVATE_KEY })).toThrow(/^evidence document\.signer: /);
    expect(existsSync(join(dir, "out"))).toBe(false);
    expect(await readdir(dir)).toEqual([]);
  });

  it("checks what is written, so values changed after record() or by a getter are refused", async () => {
    dir = await mkdtemp(join(tmpdir(), "fulfill402-m0-evidence-"));
    process.env.M0_EVIDENCE_DIR = join(dir, "out");

    const mutated = { lifecycle: ["verified"] };
    const mutatedLog = createEvidenceLog("guard-test");
    mutatedLog.record("mutated_check", mutated);
    mutated.lifecycle.push(DUMMY_SIGNATURE);
    expect(() => mutatedLog.flush()).toThrow(/^evidence document\.entries\[0\]\.observed\.lifecycle\[1\]: /);

    // Safe for record() and for flush()'s check of the live value; secret only
    // on the read made by JSON.stringify.
    let reads = 0;
    const shifty = {};
    Object.defineProperty(shifty, "state", {
      enumerable: true,
      get: () => (++reads >= 3 ? DUMMY_PRIVATE_KEY : "SETTLED"),
    });
    const getterLog = createEvidenceLog("guard-test");
    getterLog.record("getter_check", shifty as { state: string });
    expect(() => getterLog.flush()).toThrow(/^evidence document\.entries\[0\]\.observed\.state: hex run/);
    expect(reads).toBe(3);
    expect(existsSync(join(dir, "out"))).toBe(false);
  });

  it("writes nothing when M0_EVIDENCE_DIR is unset", () => {
    delete process.env.M0_EVIDENCE_DIR;
    const log = createEvidenceLog("guard-test");
    log.record("safe_check", { count: 1 });
    expect(() => log.flush()).not.toThrow();
  });

  it("refuses a suite name that is not a plain identifier or is secret-shaped, without echoing it", () => {
    for (const suite of ["../outside", "ab".repeat(16)]) {
      expect(() => createEvidenceLog(suite)).toThrow(/^evidence suite name is not a plain identifier$/);
    }
  });
});
