import { LIMITS } from "./constants.ts";
import { SafeError } from "./errors.ts";

export type SafeValue = string | number | boolean | null | SafeValue[] | { [key: string]: SafeValue };
export type SafeObject = { [key: string]: SafeValue };

/**
 * Guard for event payloads and evidence. It is a tripwire for credential and payment-payload shapes,
 * not general secret detection: payloads must be built from states, codes and counts.
 *
 * Accepted: a plain object of camelCase keys, safe integers, booleans, null, short strings without
 * control characters, and small arrays, at most 4 KiB serialized. Rejected regardless of content:
 * hex runs of 32+ digits (keys, signatures, nonces, hashes), long base64-like runs, the f402_
 * credential prefix, Bearer values, any URL, PEM blocks, and keys that name credentials or payloads.
 * Public values such as a reviewed transaction hash need an explicit allowance from the caller.
 */
const MAX_DEPTH = 4;
const MAX_STRING = 160;
const MAX_ARRAY = 32;
const KEY = /^[a-z][A-Za-z0-9]{0,47}$/;
// Evidence documents may also use snake_case check labels; event payloads may not.
const EVIDENCE_KEY = /^[a-z][A-Za-z0-9]{0,47}$|^[a-z][a-z0-9]*(?:_[a-z0-9]+){1,7}$/;
const DENIED_KEY = /signature|authori[sz]ation|payload|private|secret|password|passwd|token|cookie|mnemonic|bearer|credential|apikey|rpcurl|header/i;
const IDENTIFIER_RUN = /^[a-z][a-z0-9]{0,15}(?:[_.-][a-z0-9]{1,16})*$/;

interface Rule {
  reason: string;
  test(value: string): boolean;
}

const STRING_RULES: Rule[] = [
  { reason: "string too long", test: v => v.length > MAX_STRING },
  { reason: "control or invisible character", test: v => /[\p{Cc}\p{Cf}]/u.test(v) },
  { reason: "hex run of 32 or more digits", test: v => /[0-9a-fA-F]{32,}/.test(v) },
  { reason: "credential prefix", test: v => /f402_/i.test(v) },
  { reason: "Bearer value", test: v => /\bbearer\s+\S/i.test(v) },
  { reason: "URL", test: v => /[a-z][a-z0-9+.-]*:\/\//i.test(v) },
  { reason: "PEM block", test: v => /-----BEGIN /.test(v) },
  {
    reason: "base64-like run",
    test: v =>
      (v.match(/[A-Za-z0-9+/=_-]+/g) ?? []).some(
        run => !IDENTIFIER_RUN.test(run) && ((run.length >= 24 && /\d/.test(run) && /[A-Za-z]/.test(run)) || run.length >= 32),
      ),
  },
];

function reject(path: string, reason: string): never {
  // Name the location and the rule, never the value.
  throw new SafeError("unsafe_event", `unsafe value at ${path}: ${reason}`);
}

interface Options {
  allowed: ReadonlySet<string>;
  key: RegExp;
  maxDepth: number;
  maxArray: number;
}

function check(value: unknown, path: string, depth: number, options: Options): void {
  if (depth > options.maxDepth) reject(path, "nested too deeply");
  if (value === null || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) reject(path, "number is not a safe integer");
    return;
  }
  if (typeof value === "string") {
    if (options.allowed.has(value)) return;
    const rule = STRING_RULES.find(candidate => candidate.test(value));
    if (rule) reject(path, rule.reason);
    return;
  }
  if (Array.isArray(value)) {
    if (Object.getPrototypeOf(value) !== Array.prototype || Object.keys(value).length !== value.length) {
      reject(path, "not a plain dense array");
    }
    if (value.length > options.maxArray) reject(path, "array too long");
    value.forEach((item, index) => check(item, `${path}[${index}]`, depth + 1, options));
    return;
  }
  if (typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) reject(path, "not a plain object");
    for (const [key, item] of Object.entries(value)) {
      if (!options.key.test(key)) reject(`${path}.<key>`, "key is not a camelCase identifier");
      if (DENIED_KEY.test(key)) reject(`${path}.<key>`, "key names a credential or payload");
      check(item, `${path}.${key}`, depth + 1, options);
    }
    return;
  }
  reject(path, `${typeof value} is not a JSON value`);
}

/** Throws SafeError("unsafe_event") unless `value` is a payload-shaped plain object. */
export function assertSafePayload(
  value: unknown,
  options: { allowedValues?: ReadonlySet<string>; maxBytes?: number; evidence?: boolean } = {},
): asserts value is SafeObject {
  if (value === null || typeof value !== "object" || Array.isArray(value)) reject("payload", "not an object");
  check(value, "payload", 0, {
    allowed: options.allowedValues ?? new Set(),
    key: options.evidence ? EVIDENCE_KEY : KEY,
    maxDepth: options.evidence ? 8 : MAX_DEPTH,
    maxArray: options.evidence ? 512 : MAX_ARRAY,
  });
  const bytes = new TextEncoder().encode(JSON.stringify(value)).length;
  if (bytes > (options.maxBytes ?? LIMITS.eventPayloadBytes)) reject("payload", "serialized payload too large");
}
