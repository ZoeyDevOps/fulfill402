import { describe, expect, it } from "vitest";
import { canonicalJson, CanonicalJsonError, type CanonicalValue } from "../../src/index.ts";

describe("canonical JSON", () => {
  it("sorts keys recursively and emits compact text", () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { z: null, y: true }], c: "x" } })).toBe('{"a":{"c":"x","d":[3,{"y":true,"z":null}]},"b":1}');
  });

  it("sorts by code unit, not locale", () => {
    expect(canonicalJson({ b: 1, B: 2, a: 3, _: 4 })).toBe('{"B":2,"_":4,"a":3,"b":1}');
  });

  it("serializes bigint exactly and normalizes negative zero", () => {
    expect(canonicalJson({ big: 12345678901234567890n, zero: -0 })).toBe('{"big":12345678901234567890,"zero":0}');
  });

  it("escapes strings with JSON rules and stays stable", () => {
    const value = { text: 'line\n"quote" é  ' };
    expect(canonicalJson(value)).toBe(JSON.stringify(value));
    expect(canonicalJson(value)).toBe(canonicalJson(JSON.parse(JSON.stringify(value)) as CanonicalValue));
  });

  const rejected: Record<string, unknown> = {
    fraction: { amount: 1.5 },
    nan: { amount: Number.NaN },
    infinity: { amount: Number.POSITIVE_INFINITY },
    unsafeInteger: { amount: Number.MAX_SAFE_INTEGER + 1 },
    undefinedMember: { amount: undefined },
    date: { at: new Date(0) },
    map: { values: new Map() },
    fn: { run: () => 1 },
  };
  for (const [name, value] of Object.entries(rejected)) {
    it(`rejects ${name}`, () => {
      expect(() => canonicalJson(value as CanonicalValue)).toThrow(CanonicalJsonError);
    });
  }
});
