import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DATASET_SHA256, DATASET_VERSION, LIMITS } from "@fulfill402/contracts";
import { createEvidenceLog } from "@fulfill402/contracts/evidence";
import { generateReport, ReportError, sha256Hex } from "../../src/index.ts";

const fixtures = new URL("../../../../fixtures/", import.meta.url);
const csv = new Uint8Array(readFileSync(new URL("synthetic-sales-v1.csv", fixtures)));
// The golden files are read only by this test, for comparison.
const golden = new Uint8Array(readFileSync(new URL("expected-report.json", fixtures)));
const goldenSha = readFileSync(new URL("expected-report.sha256", fixtures), "utf8").trim();

const evidence = createEvidenceLog("report", [goldenSha, DATASET_SHA256]);

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Independent oracle: sums the CSV with plain Numbers, no shared code with the generator. */
function oracle(text: string) {
  const rows = text.trimEnd().split("\n").slice(1).map(line => line.split(","));
  const sum = (items: string[][], column: number) => items.reduce((total, row) => total + Number(row[column]), 0);
  const categories = [...new Set(rows.map(row => row[2]!))].sort();
  return {
    record_count: rows.length,
    revenue_cents: sum(rows, 3),
    cost_cents: sum(rows, 4),
    profit_cents: sum(rows, 3) - sum(rows, 4),
    by_category: categories.map(category => {
      const own = rows.filter(row => row[2] === category);
      return {
        category,
        record_count: own.length,
        revenue_cents: sum(own, 3),
        cost_cents: sum(own, 4),
        profit_cents: sum(own, 3) - sum(own, 4),
      };
    }),
  };
}

function generate(text: string) {
  return generateReport({ datasetVersion: DATASET_VERSION, csv: encoder.encode(text) });
}

describe("csv-report-v1 generation", () => {
  it("reproduces the golden report bytes and hash from the fixture", () => {
    const report = generateReport({ datasetVersion: DATASET_VERSION, csv });
    expect(Buffer.from(report.bytes).equals(Buffer.from(golden))).toBe(true);
    expect(report.sha256).toBe(goldenSha);
    expect(sha256Hex(report.bytes)).toBe(report.sha256);
    expect(report.byteLength).toBe(golden.byteLength);
    expect(decoder.decode(report.bytes)).toBe(report.text);
    expect(report.text.endsWith("}")).toBe(true);
    expect(sha256Hex(csv)).toBe(DATASET_SHA256);
    evidence.record("golden_report", {
      bytesIdentical: true,
      byteLength: report.byteLength,
      sha256: report.sha256,
      sha256MatchesGoldenFile: report.sha256 === goldenSha,
      datasetSha256: DATASET_SHA256,
      trailingNewline: false,
    });
  });

  it("is deterministic and contains only input-derived fields", () => {
    const first = generateReport({ datasetVersion: DATASET_VERSION, csv });
    const second = generateReport({ datasetVersion: DATASET_VERSION, csv: new Uint8Array(csv) });
    expect(second.text).toBe(first.text);
    const parsed = JSON.parse(first.text) as Record<string, unknown>;
    expect(Object.keys(parsed)).toEqual([
      "by_category",
      "cost_cents",
      "dataset_sha256",
      "dataset_version",
      "profit_cents",
      "record_count",
      "report_version",
      "revenue_cents",
    ]);
    expect(first.text).not.toMatch(/order|attempt|generation|created|time|date/i);
  });

  it("matches an independent oracle on the fixture and on changed inputs", () => {
    const text = decoder.decode(csv);
    const cases = {
      fixture: text,
      revenueChanged: text.replace("R001,2026-01,software,120000,", "R001,2026-01,software,120001,"),
      newCategory: `${text}R013,2026-05,consulting,5000,7000\n`,
      reordered: [text.split("\n")[0], ...text.trimEnd().split("\n").slice(1).reverse()].join("\n") + "\n",
    };
    const observed: Record<string, boolean> = {};
    for (const [name, input] of Object.entries(cases)) {
      const report = generate(input);
      const parsed = JSON.parse(report.text) as Record<string, unknown>;
      expect({ ...parsed, dataset_sha256: undefined, dataset_version: undefined, report_version: undefined }).toEqual({
        ...oracle(input),
        dataset_sha256: undefined,
        dataset_version: undefined,
        report_version: undefined,
      });
      expect(parsed["dataset_sha256"]).toBe(sha256Hex(encoder.encode(input)));
      observed[`${name}MatchesOracle`] = true;
      observed[`${name}MatchesGolden`] = report.sha256 === goldenSha;
    }
    expect(observed["fixtureMatchesGolden"]).toBe(true);
    expect(observed["revenueChangedMatchesGolden"]).toBe(false);
    expect(observed["newCategoryMatchesGolden"]).toBe(false);
    // Same totals, different bytes: the dataset hash binds the exact input.
    expect(observed["reorderedMatchesGolden"]).toBe(false);
    const changed = JSON.parse(generate(cases.revenueChanged).text) as { revenue_cents: number; profit_cents: number };
    expect(changed.revenue_cents).toBe(1_300_001);
    expect(changed.profit_cents).toBe(905_001);
    evidence.record("changed_inputs", observed);
  });

  it("allows negative profit and keeps amounts exact", () => {
    const report = generate("record_id,month,category,revenue_cents,cost_cents\nA1,2026-01,loss,100,999999999999\n");
    expect(JSON.parse(report.text)).toMatchObject({ profit_cents: 100 - 999_999_999_999, cost_cents: 999_999_999_999 });
  });

  it("rejects an unsupported dataset version", () => {
    expect(() => generateReport({ datasetVersion: "synthetic-sales-v2", csv })).toThrow(ReportError);
  });

  it("refuses a report larger than the limit", () => {
    const rows = Array.from({ length: 700 }, (_, index) => `C${index},2026-01,${"c".repeat(26)}${String(index).padStart(5, "0")},1,1`);
    const input = `record_id,month,category,revenue_cents,cost_cents\n${rows.join("\n")}\n`;
    expect(encoder.encode(input).byteLength).toBeLessThanOrEqual(LIMITS.datasetBytes);
    let code: string | undefined;
    try {
      generate(input);
    } catch (error) {
      code = (error as ReportError).code;
    }
    expect(code).toBe("report_too_large");
    evidence.record("report_size_limit", { limitBytes: LIMITS.reportBytes, oversizedRejected: code === "report_too_large" });
  });

  it("computes the report without reading or embedding the golden output", () => {
    const sourceDir = fileURLToPath(new URL("../../src/", import.meta.url));
    const source = readdirSync(sourceDir)
      .map(name => readFileSync(join(sourceDir, name), "utf8"))
      .join("\n");
    for (const forbidden of ["expected-report", goldenSha, "1300000", "905000", "395000", "readFile"]) {
      expect(source).not.toContain(forbidden);
    }
    evidence.record("independent_computation", { generatorReadsGolden: false, generatorEmbedsTotals: false });
    evidence.flush();
  });
});
