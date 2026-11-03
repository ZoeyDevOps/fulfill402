import { createHash } from "node:crypto";
import { DATASET_VERSION, LIMITS, REPORT_VERSION } from "@fulfill402/contracts";
import { canonicalJson } from "./canonical-json.ts";
import { parseSalesCsv } from "./csv.ts";
import { ReportError } from "./errors.ts";

export interface ReportInput {
  datasetVersion: string;
  /** The dataset bytes exactly as read; dataset_sha256 is computed from them. */
  csv: Uint8Array;
}

export interface GeneratedReport {
  /** Canonical report text. */
  text: string;
  /** The exact UTF-8 bytes of `text`; this is what is stored, returned and hashed. */
  bytes: Uint8Array;
  /** Lowercase hex SHA-256 of `bytes`. */
  sha256: string;
  byteLength: number;
}

interface Totals {
  recordCount: number;
  revenueCents: bigint;
  costCents: bigint;
}

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

function exact(value: bigint): bigint {
  if (value > MAX_SAFE || value < -MAX_SAFE) {
    throw new ReportError("amount_out_of_range", "a report amount exceeds the exactly representable integer range");
  }
  return value;
}

function totalsJson(totals: Totals) {
  return {
    record_count: totals.recordCount,
    revenue_cents: exact(totals.revenueCents),
    cost_cents: exact(totals.costCents),
    profit_cents: exact(totals.revenueCents - totals.costCents),
  };
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Computes the csv-report-v1 report from the dataset bytes. The output contains only values derived
 * from the input: no timestamp, order ID, attempt or generation. It is computed here, never read
 * from a stored expected report.
 */
export function generateReport(input: ReportInput): GeneratedReport {
  if (input.datasetVersion !== DATASET_VERSION) {
    throw new ReportError("unsupported_dataset_version", `only ${DATASET_VERSION} is supported`);
  }
  const records = parseSalesCsv(input.csv);

  const overall: Totals = { recordCount: 0, revenueCents: 0n, costCents: 0n };
  const byCategory = new Map<string, Totals>();
  for (const record of records) {
    const totals = byCategory.get(record.category) ?? { recordCount: 0, revenueCents: 0n, costCents: 0n };
    totals.recordCount += 1;
    totals.revenueCents += record.revenueCents;
    totals.costCents += record.costCents;
    byCategory.set(record.category, totals);
    overall.recordCount += 1;
    overall.revenueCents += record.revenueCents;
    overall.costCents += record.costCents;
  }

  const categories = [...byCategory.keys()].sort();
  const text = canonicalJson({
    report_version: REPORT_VERSION,
    dataset_version: DATASET_VERSION,
    dataset_sha256: sha256Hex(input.csv),
    ...totalsJson(overall),
    by_category: categories.map(category => ({ category, ...totalsJson(byCategory.get(category)!) })),
  });

  const bytes = new TextEncoder().encode(text);
  if (bytes.byteLength > LIMITS.reportBytes) {
    throw new ReportError("report_too_large", `report exceeds ${LIMITS.reportBytes} bytes`);
  }
  return { text, bytes, sha256: sha256Hex(bytes), byteLength: bytes.byteLength };
}
