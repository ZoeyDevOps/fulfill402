import { LIMITS } from "@fulfill402/contracts";
import { ReportError } from "./errors.ts";

export interface SalesRecord {
  recordId: string;
  month: string;
  category: string;
  revenueCents: bigint;
  costCents: bigint;
}

export const SALES_HEADER = "record_id,month,category,revenue_cents,cost_cents";

const RECORD_ID = /^[A-Z][A-Z0-9]{0,15}$/;
const MONTH = /^[0-9]{4}-(?:0[1-9]|1[0-2])$/;
const CATEGORY = /^[a-z][a-z0-9_]{0,31}$/;
// Non-negative integer cents without sign, leading zeros, exponent or fraction; at most 12 digits,
// so 1,000 records cannot sum past Number.MAX_SAFE_INTEGER.
const CENTS = /^(?:0|[1-9][0-9]{0,11})$/;

function invalid(line: number, rule: string): never {
  // Messages name the line and rule; the input is bundled synthetic data, but keep them value-free.
  throw new ReportError("invalid_dataset", `line ${line}: ${rule}`);
}

/**
 * Parses the fixed sales CSV strictly: UTF-8 without BOM, LF line endings, the exact header, five
 * unquoted fields per record, no blank lines, at most one trailing newline, bounded size and count.
 */
export function parseSalesCsv(bytes: Uint8Array): SalesRecord[] {
  if (bytes.byteLength > LIMITS.datasetBytes) {
    throw new ReportError("invalid_dataset", `dataset exceeds ${LIMITS.datasetBytes} bytes`);
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new ReportError("invalid_dataset", "dataset is not valid UTF-8");
  }
  if (text.startsWith("﻿")) invalid(1, "byte order mark is not allowed");
  if (text.includes("\r")) invalid(1, "only LF line endings are allowed");

  const lines = text.endsWith("\n") ? text.slice(0, -1).split("\n") : text.split("\n");
  if (lines[0] !== SALES_HEADER) invalid(1, "header does not match the fixed column list");
  const rows = lines.slice(1);
  if (rows.length === 0) invalid(2, "dataset has no records");
  if (rows.length > LIMITS.datasetRecords) {
    throw new ReportError("invalid_dataset", `dataset exceeds ${LIMITS.datasetRecords} records`);
  }

  const seen = new Set<string>();
  return rows.map((row, index) => {
    const line = index + 2;
    if (row === "") invalid(line, "blank lines are not allowed");
    if (row.includes('"')) invalid(line, "quoted fields are not supported");
    const fields = row.split(",");
    if (fields.length !== 5) invalid(line, "expected exactly 5 fields");
    const [recordId, month, category, revenue, cost] = fields as [string, string, string, string, string];
    if (!RECORD_ID.test(recordId)) invalid(line, "record_id is invalid");
    if (seen.has(recordId)) invalid(line, "record_id is duplicated");
    seen.add(recordId);
    if (!MONTH.test(month)) invalid(line, "month must be YYYY-MM");
    if (!CATEGORY.test(category)) invalid(line, "category is invalid");
    if (!CENTS.test(revenue)) invalid(line, "revenue_cents must be a non-negative integer");
    if (!CENTS.test(cost)) invalid(line, "cost_cents must be a non-negative integer");
    return { recordId, month, category, revenueCents: BigInt(revenue), costCents: BigInt(cost) };
  });
}
