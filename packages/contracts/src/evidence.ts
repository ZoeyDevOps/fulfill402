import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { assertSafePayload, type SafeObject, type SafeValue } from "./safe-payload.ts";

/**
 * Collects sanitized test observations for docs/evidence/m1. Nothing is written unless
 * M1_EVIDENCE_DIR is set. Every entry passes the payload guard, both as built and as serialized;
 * named public values (such as the fixture's published hashes) are allowed explicitly.
 */
export function createEvidenceLog(suite: string, publicValues: readonly string[] = []) {
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(suite)) throw new Error("evidence suite name is not a plain identifier");
  const allowedValues = new Set(publicValues);
  const entries: SafeObject[] = [];
  const guard = (value: unknown) => assertSafePayload(value, { allowedValues, maxBytes: 256 * 1024, evidence: true });
  return {
    record(check: string, observed: SafeValue): void {
      const entry = { check, observed };
      guard(entry);
      entries.push(entry);
    },
    flush(extra: SafeObject = {}): void {
      const dir = process.env["M1_EVIDENCE_DIR"];
      if (!dir) return;
      const document = {
        suite,
        recordedAt: new Date().toISOString(),
        node: process.version,
        platform: `${process.platform}-${process.arch}`,
        ...extra,
        entries,
      };
      guard(document);
      const text = JSON.stringify(document, null, 2);
      guard(JSON.parse(text));
      const target = resolve(dir);
      mkdirSync(target, { recursive: true });
      writeFileSync(join(target, `${suite}.json`), `${text}\n`);
    },
  };
}
