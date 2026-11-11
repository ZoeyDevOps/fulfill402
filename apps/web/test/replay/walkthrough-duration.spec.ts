import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { REPO_ROOT } from "./support.ts";
import { measureWalkthrough } from "./walkthrough-duration.ts";

const original = join(REPO_ROOT, "docs/evidence/m6/a1415a2/walkthrough/walkthrough.webm");

test("walkthrough duration is the saved media duration, independent of wall clock", () => {
  const measurement = measureWalkthrough(original, 102_566);
  expect(measurement.durationMs).toBeCloseTo(111_760, 0);
  expect(measurement.wallClockDurationMs).toBe(102_566);
  expect(measurement.measuredBy).toContain("ffprobe");
  expect(measurement.segmentOffsetsMeasuredBy).toContain("not video timestamps");
});

test("the 90-120 second video guard rejects a trimmed fixture despite a valid wall clock", () => {
  const directory = mkdtempSync(join(tmpdir(), "f402-short-walkthrough-"));
  try {
    const trimmed = join(directory, "trimmed.webm");
    execFileSync("ffmpeg", ["-v", "error", "-i", original, "-t", "1", "-c", "copy", trimmed], { timeout: 30_000 });
    expect(() => measureWalkthrough(trimmed, 102_566)).toThrow(/saved video duration .* must be between 90 and 120 seconds/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
