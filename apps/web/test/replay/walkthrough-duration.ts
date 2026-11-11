import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

/** Media duration is read only after saving the video; wall-clock segment offsets remain separate. */
export function measureWalkthrough(videoPath: string, wallClockDurationMs: number) {
  const probe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration",
    "-of", "json", videoPath], { encoding: "utf8", timeout: 30_000, windowsHide: true })) as {
      format?: { duration?: string };
    };
  const durationMs = Number(probe.format?.duration) * 1000;
  assert(Number.isFinite(durationMs), "saved video has no finite media duration");
  assert(durationMs >= 90_000 && durationMs <= 120_000,
    `saved video duration ${durationMs} ms must be between 90 and 120 seconds`);
  return { durationMs, wallClockDurationMs,
    measuredBy: "ffprobe format.duration of the saved walkthrough.webm, converted from seconds to milliseconds",
    wallClockMeasuredBy: "wall clock from page creation to browser context close",
    segmentOffsetsMeasuredBy: "wall clock from page creation; not video timestamps" };
}
