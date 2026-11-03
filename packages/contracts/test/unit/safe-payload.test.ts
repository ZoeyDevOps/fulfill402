import { describe, expect, it } from "vitest";
import { assertSafePayload, newEventSchema, SafeError } from "../../src/index.ts";

// Fixed dummy values shaped like the secrets the lab handles; none is a real credential.
const DUMMY = {
  privateKey: "0x" + "11".repeat(32),
  signature: "0x" + "22".repeat(65),
  nonce: "0x" + "33".repeat(32),
  buyerToken: "f402_buyer_" + "44".repeat(32),
  bearer: "Bearer abc.def.ghi",
  paymentHeader: Buffer.from(JSON.stringify({ x402Version: 2, payload: { signature: "0x" + "55".repeat(65) } })).toString("base64"),
  rpcUrl: "https://base-sepolia.invalid/v2/key",
  pem: "-----BEGIN PRIVATE KEY-----",
  zeroWidth: "ab​cd",
};

function rejected(value: unknown): string {
  try {
    assertSafePayload(value);
  } catch (error) {
    expect(error).toBeInstanceOf(SafeError);
    expect((error as SafeError).code).toBe("unsafe_event");
    return (error as SafeError).message;
  }
  throw new Error("expected rejection");
}

describe("safe payload guard", () => {
  it("accepts states, codes, counts and durations", () => {
    expect(() =>
      assertSafePayload({
        state: "PAYMENT_PENDING",
        errorCode: "invalid_exact_evm_nonce_already_used",
        attempts: 2,
        durationMs: 15_652,
        retried: false,
        checkpoint: "worker_after_claim",
        amountAtomic: "10000",
        nested: { generation: 1, labels: ["simulated", "csv-report-v1"] },
      }),
    ).not.toThrow();
  });

  for (const [name, value] of Object.entries(DUMMY)) {
    it(`rejects a ${name}-shaped string, also when nested, without echoing it`, () => {
      expect(rejected({ note: value })).not.toContain(value);
      expect(rejected({ outer: { list: [1, { deep: value }] } })).not.toContain(value);
    });
  }

  it("rejects keys that name credentials or payloads", () => {
    for (const key of ["signature", "paymentPayload", "authorization", "privateKey", "bootstrapToken", "cookie", "rpcUrl", "headers"]) {
      expect(rejected({ [key]: "x" })).toContain("<key>");
    }
    expect(rejected({ "snake_case": 1 })).toContain("camelCase");
  });

  it("rejects non-JSON shapes and fractional numbers", () => {
    rejected([1, 2]);
    rejected({ when: new Date(0) });
    rejected({ amount: 0.5 });
    rejected({ big: 1n });
    rejected({ list: Array.from({ length: 33 }, () => 1) });
    rejected({ a: { b: { c: { d: { e: { f: 1 } } } } } });
    rejected({ text: "x".repeat(161) });
  });

  it("allows an explicitly named public value", () => {
    const publicHash = "ab".repeat(32);
    expect(() => assertSafePayload({ sha256: publicHash }, { allowedValues: new Set([publicHash]) })).not.toThrow();
    rejected({ sha256: publicHash });
  });

  it("validates events through the schema", () => {
    const ok = newEventSchema.safeParse({ eventType: "run.started", entityType: "run", entityId: "r1", actor: "operator", data: {} });
    expect(ok.success).toBe(true);
    const bad = newEventSchema.safeParse({ eventType: "run.started", entityType: "run", entityId: "r1", actor: "operator", data: { token: DUMMY.buyerToken } });
    expect(bad.success).toBe(false);
    const unknownType = newEventSchema.safeParse({ eventType: "shell.exec", entityType: "run", entityId: "r1", actor: "operator", data: {} });
    expect(unknownType.success).toBe(false);
  });
});
