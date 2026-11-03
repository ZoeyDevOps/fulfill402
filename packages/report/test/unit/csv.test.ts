import { describe, expect, it } from "vitest";
import { LIMITS } from "@fulfill402/contracts";
import { parseSalesCsv, ReportError, SALES_HEADER } from "../../src/index.ts";

const encoder = new TextEncoder();
const row = "R001,2026-01,software,120000,30000";

function codeOf(input: string | Uint8Array): string | undefined {
  try {
    parseSalesCsv(typeof input === "string" ? encoder.encode(input) : input);
    return undefined;
  } catch (error) {
    expect(error).toBeInstanceOf(ReportError);
    return (error as ReportError).code;
  }
}

describe("sales CSV validation", () => {
  it("parses exact integer cents", () => {
    const [record] = parseSalesCsv(encoder.encode(`${SALES_HEADER}\n${row}\n`));
    expect(record).toEqual({ recordId: "R001", month: "2026-01", category: "software", revenueCents: 120000n, costCents: 30000n });
    expect(parseSalesCsv(encoder.encode(`${SALES_HEADER}\n${row}`))).toHaveLength(1);
  });

  const invalid: Record<string, string | Uint8Array> = {
    empty: "",
    headerOnly: `${SALES_HEADER}\n`,
    wrongHeader: `record_id,month,category,revenue,cost\n${row}\n`,
    reorderedHeader: `month,record_id,category,revenue_cents,cost_cents\n${row}\n`,
    extraColumn: `${SALES_HEADER}\n${row},1\n`,
    missingColumn: `${SALES_HEADER}\nR001,2026-01,software,120000\n`,
    fraction: `${SALES_HEADER}\nR001,2026-01,software,1200.50,30000\n`,
    negative: `${SALES_HEADER}\nR001,2026-01,software,-1,30000\n`,
    plusSign: `${SALES_HEADER}\nR001,2026-01,software,+1,30000\n`,
    leadingZero: `${SALES_HEADER}\nR001,2026-01,software,0120000,30000\n`,
    exponent: `${SALES_HEADER}\nR001,2026-01,software,1e5,30000\n`,
    tooManyDigits: `${SALES_HEADER}\nR001,2026-01,software,1000000000000,30000\n`,
    emptyField: `${SALES_HEADER}\nR001,2026-01,,120000,30000\n`,
    whitespace: `${SALES_HEADER}\nR001,2026-01,software, 120000,30000\n`,
    quoted: `${SALES_HEADER}\nR001,2026-01,"software",120000,30000\n`,
    duplicateId: `${SALES_HEADER}\n${row}\n${row}\n`,
    badMonth: `${SALES_HEADER}\nR001,2026-13,software,120000,30000\n`,
    badCategory: `${SALES_HEADER}\nR001,2026-01,Soft Ware,120000,30000\n`,
    badRecordId: `${SALES_HEADER}\nr001,2026-01,software,120000,30000\n`,
    crlf: `${SALES_HEADER}\r\n${row}\r\n`,
    blankLine: `${SALES_HEADER}\n${row}\n\nR002,2026-01,software,1,1\n`,
    doubleTrailingNewline: `${SALES_HEADER}\n${row}\n\n`,
    bom: `﻿${SALES_HEADER}\n${row}\n`,
    invalidUtf8: new Uint8Array([...encoder.encode(`${SALES_HEADER}\n`), 0xff, 0xfe, 0x0a]),
    oversized: `${SALES_HEADER}\n${"R001,2026-01,software,120000,30000\n".repeat(Math.ceil(LIMITS.datasetBytes / 30))}`,
    tooManyRecords: `${SALES_HEADER}\n${Array.from({ length: LIMITS.datasetRecords + 1 }, (_, i) => `R${i},2026-01,a,1,1`).join("\n")}\n`,
  };

  for (const [name, input] of Object.entries(invalid)) {
    it(`rejects ${name}`, () => {
      expect(codeOf(input)).toBe("invalid_dataset");
    });
  }

  it("names the line and rule without echoing field values", () => {
    try {
      parseSalesCsv(encoder.encode(`${SALES_HEADER}\nR001,2026-01,software,12x34,30000\n`));
      expect.unreachable();
    } catch (error) {
      expect((error as Error).message).toBe("line 2: revenue_cents must be a non-negative integer");
    }
  });
});
