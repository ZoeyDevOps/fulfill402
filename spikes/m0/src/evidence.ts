import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { BASE_SEPOLIA_USDC } from "./constants.ts";

export type Safe = string | number | boolean | null | Safe[] | { [key: string]: Safe };

/**
 * Guard for M0 evidence files. It is a tripwire for the secret formats this
 * spike handles, not general secret detection.
 *
 * Evidence is meant to hold counts, booleans, states, reason codes, versions,
 * timestamps, timings, and named public constants. The guard does not check
 * that values mean any of those things. It enforces plain JSON (validated
 * again in exactly the serialized form that is written), identifier field
 * names, and strings of at most 160 characters without control or invisible
 * characters. It rejects, independent of their content: hex runs of 32+ digits
 * (private keys, nonces, hashes, signatures, addresses), encoded x402 headers,
 * the f402_buyer_ bearer token, Bearer values, URLs carrying credentials, and
 * PEM blocks. Heuristics also reject base64-like runs and byte arrays. A short
 * or unfamiliar secret, or one split by separators, can still pass, so evidence
 * must be built from counts and states, never from raw payloads or headers.
 */
const MAX_STRING_LENGTH = 160;
const MAX_DEPTH = 12;

/** Exact public values that may appear although they are long hex. */
const PUBLIC_VALUES = new Set<string>([BASE_SEPOLIA_USDC]);

const FIELD_NAME = /^[a-z][A-Za-z0-9]{0,47}$|^[a-z][a-z0-9]*(?:_[a-z0-9]+){1,7}$/;
const SUITE_NAME = /^[a-z][a-z0-9-]{0,31}$/;
// Characters base64, base64url, and hex encodings are made of.
const ENCODED_RUN = /[A-Za-z0-9+/=_-]+/g;
// Lowercase snake/kebab identifiers such as f1_dropped_response_recovery or
// invalid_exact_evm_nonce_already_used; each segment is at most 16 characters.
const IDENTIFIER_RUN = /^[a-z][a-z0-9]{0,15}(?:[_-][a-z0-9]{1,16})*$/;

interface Rule {
  reason: string;
  matches(value: string): boolean;
}

/** Deterministic: formats this spike produces or handles, whatever their content. */
const SECRET_FORMATS: Rule[] = [
  // Zero-width and control characters could hide a hex run from the rule below.
  { reason: "control or invisible character", matches: v => /[\p{Cc}\p{Cf}]/u.test(v) },
  { reason: "hex run of 32 or more digits", matches: v => /[0-9a-fA-F]{32,}/.test(v) },
  { reason: "buyer bearer token", matches: v => /f402_buyer_/i.test(v) },
  { reason: "Bearer credential", matches: v => /\bbearer\s+\S/i.test(v) },
  { reason: "URL with credentials", matches: v => /[a-z][a-z0-9+.-]*:\/\/[^\s/@]*:[^\s/@]*@/i.test(v) },
  { reason: "PEM block", matches: v => /-----BEGIN [A-Z0-9 ]+-----/.test(v) },
];

// Heuristic: an encoded run is long and mixes digits with letters, or is very
// long; lowercase identifiers are exempt.
function hasEncodedLookingRun(value: string): boolean {
  return (value.match(ENCODED_RUN) ?? []).some(
    run =>
      !IDENTIFIER_RUN.test(run) &&
      ((run.length >= 24 && /\d/.test(run) && /[A-Za-z]/.test(run)) || run.length >= 32),
  );
}

const VALUE_RULES: Rule[] = [
  { reason: `string longer than ${MAX_STRING_LENGTH} characters`, matches: v => v.length > MAX_STRING_LENGTH },
  ...SECRET_FORMATS,
  { reason: "base64-like run", matches: hasEncodedLookingRun },
];

// Field names come from code, so identifier syntax plus the deterministic
// formats suffice; the digit limit is a heuristic against data used as a key.
const FIELD_NAME_RULES: Rule[] = [
  { reason: "field name is not a plain identifier", matches: v => !FIELD_NAME.test(v) },
  ...SECRET_FORMATS,
  { reason: "field name with more than four digits", matches: v => (v.match(/\d/g) ?? []).length > 4 },
];

// Heuristic: 16+ integers that all fit in a byte look like key or nonce bytes
// (for example Array.from(buffer) or a Buffer's JSON form).
function isByteArrayLike(value: unknown[]): boolean {
  return value.length >= 16 && value.every(item => Number.isInteger(item) && (item as number) >= 0 && (item as number) <= 255);
}

function violation(value: string, rules: Rule[]): string | undefined {
  return rules.find(rule => rule.matches(value))?.reason;
}

function reject(path: string, reason: string): never {
  // The message names the location and the rule, never the value.
  throw new Error(`evidence ${path}: ${reason}`);
}

/** Throws unless `value` is evidence-shaped; see the module comment for what that means. */
export function assertEvidenceSafe(value: unknown, path = "value", depth = 0): asserts value is Safe {
  if (depth > MAX_DEPTH) reject(path, `nested deeper than ${MAX_DEPTH} levels or cyclic`);
  if (value === null || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) reject(path, "number is not finite");
    return;
  }
  if (typeof value === "string") {
    const reason = PUBLIC_VALUES.has(value) ? undefined : violation(value, VALUE_RULES);
    if (reason) reject(path, reason);
    return;
  }
  if (Array.isArray(value)) {
    // Extra own properties (such as toJSON), holes, and subclasses would make
    // the written JSON differ from what is checked here.
    if (Object.getPrototypeOf(value) !== Array.prototype || Object.keys(value).length !== value.length) {
      reject(path, "not a plain dense array");
    }
    if (isByteArrayLike(value)) reject(path, "byte-array-like numbers");
    value.forEach((item, index) => assertEvidenceSafe(item, `${path}[${index}]`, depth + 1));
    return;
  }
  if (typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) reject(path, "not a plain object or array");
    for (const [key, item] of Object.entries(value)) {
      const reason = violation(key, FIELD_NAME_RULES);
      if (reason) reject(`${path}.<field>`, reason);
      assertEvidenceSafe(item, `${path}.${key}`, depth + 1);
    }
    return;
  }
  reject(path, `${typeof value} is not a JSON evidence value`);
}

/**
 * Collects sanitized observations for docs/evidence. Written only when
 * M0_EVIDENCE_DIR is set, so ordinary runs leave the tree untouched.
 */
export function createEvidenceLog(suite: string) {
  if (!SUITE_NAME.test(suite) || violation(suite, VALUE_RULES)) {
    throw new Error("evidence suite name is not a plain identifier");
  }
  const entries: { check: string; observed: Safe }[] = [];
  return {
    record(check: string, observed: Safe): void {
      const reason = violation(check, VALUE_RULES);
      if (reason) reject("check name", reason);
      assertEvidenceSafe(observed, check);
      entries.push({ check, observed });
    },
    flush(extra: Record<string, Safe> = {}): void {
      const dir = process.env.M0_EVIDENCE_DIR;
      if (!dir) return;
      const document = {
        suite,
        recordedAt: new Date().toISOString(),
        node: process.version,
        platform: `${process.platform}-${process.arch}`,
        ...extra,
        entries,
      };
      // Check the live values (so non-JSON values are refused, not silently
      // dropped), then the exact text that will be written.
      assertEvidenceSafe(document, "document");
      const text = JSON.stringify(document, null, 2);
      assertEvidenceSafe(JSON.parse(text), "document");
      const target = resolve(dir);
      mkdirSync(target, { recursive: true });
      writeFileSync(join(target, `${suite}.json`), `${text}\n`);
    },
  };
}
