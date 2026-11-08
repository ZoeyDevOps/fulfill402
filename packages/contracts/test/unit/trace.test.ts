import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import {
  buildTrace, DISPLAYABLE_EVENT_KEYS, EVENT_DATA_ALLOWLIST, LIMITS, projectEventData, scanTraceText, serializeTrace, toDisplayEvent,
  TRACE_SCHEMA_VERSION, validateTrace, type EventEnvelope, type TraceFile,
} from "../../src/index.ts";

/** M6 (ADR-066): the shared allowlist projection and the fulfill402.trace.v1 validator. */
const RUN = "0b6f1c2e-6c55-4a43-9a51-1f0c2d3e4f50";
const OTHER_RUN = "7d1e2f30-4a5b-4c6d-8e7f-901a2b3c4d5e";
const CLI = fileURLToPath(new URL("../../src/cli/trace-validate.ts", import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "f402-trace-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function event(seq: number, data: Record<string, unknown> = {}, overrides: Partial<EventEnvelope> = {}): EventEnvelope {
  return { schemaVersion: TRACE_SCHEMA_VERSION, runId: RUN, seq, timestamp: `2026-11-08T04:00:0${seq % 10}.000Z`, actor: "api",
    eventType: "order.admitted", entityType: "order", entityId: "c4a1d2e3-0000-4000-8000-00000000000a", correlationId: null,
    paymentMode: "simulated", data: data as EventEnvelope["data"], ...overrides };
}

function trace(events: EventEnvelope[] = [event(1, { paymentState: "SETTLED" }), event(2, { generation: 1 }), event(3, { reason: "checkpoint_not_reached" })]): TraceFile {
  return buildTrace({ runId: RUN, paymentMode: "simulated", state: "COMPLETED" }, events);
}

/** A JSON copy that the tests then corrupt in one place. */
const copy = (value: TraceFile): Record<string, unknown> & { events: Record<string, unknown>[] } => JSON.parse(JSON.stringify(value));

describe("shared allowlist", () => {
  it("is the dashboard's list and the trace's list", () => {
    expect(DISPLAYABLE_EVENT_KEYS).toBe(EVENT_DATA_ALLOWLIST);
    const envelope = event(1, { generation: 2, internalNote: "kept_out" });
    expect(toDisplayEvent(envelope).data).toEqual(trace([envelope]).events[0]!.data);
  });

  it("drops a field added to an event but not to the allowlist, and counts it", () => {
    const built = trace([event(1, { generation: 2, paymentNonceHint: "abc", newDiagnostic: 7 })]);
    expect(built.events[0]!.data).toEqual({ generation: 2 });
    expect(built.events[0]!.omittedFields).toBe(2);
    expect(serializeTrace(built)).not.toContain("paymentNonceHint");
    expect(serializeTrace(built)).not.toContain("newDiagnostic");
  });

  it("withholds non-token values under allowlisted keys: paths, URLs, header values, prose, objects", () => {
    const projected = projectEventData({ reason: "C:\\Users\\someone\\.local\\lab", owner: "/home/someone/.local", checkpoint: "https://rpc.example/key",
      outcome: "Bearer f402_buyer_x", releasedBy: "a=b; c", control: { nested: "x" }, generation: 1.5, final: true });
    expect(projected.data).toEqual({ final: true });
    expect(projected.omittedFields).toBe(7);
  });

  it("withholds an allowlisted field whose value is not a code, and keeps the rest", () => {
    // Per-key rules (ADR-069) decide first; the payload tripwire stays as the second line, and the
    // writer refuses such a value before it can reach a row at all.
    const projected = projectEventData({ owner: "ab".repeat(20), generation: 3 });
    expect(projected).toEqual({ data: { generation: 3 }, omittedFields: 1 });
  });
});

describe("validateTrace", () => {
  it("accepts a built trace, and the file is deterministic", () => {
    const built = trace();
    const checked = validateTrace(built, { runId: RUN, text: serializeTrace(built) });
    expect(checked).toMatchObject({ ok: true });
    expect(serializeTrace(trace())).toBe(serializeTrace(built));
    expect(built).toMatchObject({ eventCount: 3, lastSeq: 3, simulated: true });
  });

  it("rejects an event field that is not in the allowlist", () => {
    const tampered = copy(trace());
    (tampered.events[1]!["data"] as Record<string, unknown>)["paymentSignature"] = "0x00";
    expect(validateTrace(tampered)).toEqual({ ok: false, reason: "unlisted_field", at: "events[1].data" });
    const extraEnvelopeField = copy(trace());
    extraEnvelopeField.events[0]!["rawHeaders"] = "x";
    expect(validateTrace(extraEnvelopeField)).toMatchObject({ ok: false, reason: "shape" });
    const extraFileField = copy(trace());
    extraFileField["environment"] = {};
    expect(validateTrace(extraFileField)).toMatchObject({ ok: false, reason: "shape" });
  });

  it("rejects a version mismatch on the file and on an event", () => {
    const file = copy(trace());
    file["schemaVersion"] = "fulfill402.trace.v2";
    expect(validateTrace(file)).toEqual({ ok: false, reason: "version_mismatch", at: "file.schemaVersion" });
    const inner = copy(trace());
    inner.events[2]!["schemaVersion"] = "fulfill402.trace.v0";
    expect(validateTrace(inner)).toEqual({ ok: false, reason: "version_mismatch", at: "events[2].schemaVersion" });
  });

  it("rejects an oversized trace before parsing its shape", () => {
    const big = { schemaVersion: TRACE_SCHEMA_VERSION, padding: "x".repeat(LIMITS.traceExportBytes) };
    expect(validateTrace(big)).toEqual({ ok: false, reason: "too_large", at: "file" });
  });

  it("rejects a foreign run id on an event and an unexpected run for the file", () => {
    const foreign = copy(trace());
    foreign.events[1]!["runId"] = OTHER_RUN;
    expect(validateTrace(foreign)).toEqual({ ok: false, reason: "foreign_run", at: "events[1].runId" });
    expect(validateTrace(trace(), { runId: OTHER_RUN })).toEqual({ ok: false, reason: "foreign_run", at: "file.runId" });
  });

  it("rejects out-of-sequence, duplicated and gapped events", () => {
    const swapped = copy(trace());
    swapped.events = [swapped.events[1]!, swapped.events[0]!, swapped.events[2]!];
    expect(validateTrace(swapped)).toEqual({ ok: false, reason: "sequence", at: "events[0].seq" });
    const duplicated = copy(trace());
    duplicated.events[2]!["seq"] = 2;
    expect(validateTrace(duplicated)).toEqual({ ok: false, reason: "sequence", at: "events[2].seq" });
    const gapped = copy(trace([event(1), event(2), event(4)]));
    expect(validateTrace(gapped)).toEqual({ ok: false, reason: "sequence", at: "events[2].seq" });
    const truncated = copy(trace());
    truncated.events.pop();
    expect(validateTrace(truncated)).toEqual({ ok: false, reason: "count_mismatch", at: "file.eventCount" });
  });

  it("rejects a mode mismatch and credential-shaped references", () => {
    const mode = copy(trace());
    mode["simulated"] = false;
    expect(validateTrace(mode)).toMatchObject({ ok: false, reason: "mode_mismatch" });
    const keyAsEntity = copy(trace());
    keyAsEntity.events[0]!["entityId"] = "9f".repeat(32);
    expect(validateTrace(keyAsEntity)).toMatchObject({ ok: false, reason: "shape", at: "events[0].entityId" });
  });

  it("rejects an entity or correlation reference whose shape no event writes", () => {
    // A token passes the charset rule, so the closed reference shapes have to refuse it on their own.
    for (const token of [`ghp_${"A1b2C3d4E5".repeat(4)}`, "sk_live_4eC39HqLyjWDarjtT1zdp7dc", "drop_response_ghp_x"]) {
      const asEntity = copy(trace());
      asEntity.events[0]!["entityId"] = token;
      expect(validateTrace(asEntity)).toMatchObject({ ok: false, reason: "shape", at: "events[0].entityId" });
      const asCorrelation = copy(trace());
      asCorrelation.events[0]!["correlationId"] = token;
      expect(validateTrace(asCorrelation)).toMatchObject({ ok: false, reason: "shape", at: "events[0].correlationId" });
    }
    // The shapes the writer does emit still pass: a row uuid, a worker id, a scenario control name.
    const worker = copy(trace([event(1, {}, { entityType: "worker", entityId: "w43d6c9c49176-1" })]));
    expect(validateTrace(worker).ok).toBe(true);
    const scenario = copy(trace([event(1, {}, { entityType: "scenario", entityId: "release_checkpoint" })]));
    expect(validateTrace(scenario).ok).toBe(true);
    const workerToken = copy(trace([event(1, {}, { entityType: "worker", entityId: "ghp_worker" })]));
    expect(validateTrace(workerToken)).toMatchObject({ ok: false, reason: "shape", at: "events[0].entityId" });
    const scenarioToken = copy(trace([event(1, {}, { entityType: "scenario", entityId: "not_a_known_control" })]));
    expect(validateTrace(scenarioToken)).toMatchObject({ ok: false, reason: "shape", at: "events[0].entityId" });
  });

  it("rejects seeded secrets that survive in the serialized bytes", () => {
    const built = trace();
    for (const secret of [`f402_buyer_${"5c".repeat(32)}`, "Bearer abc", "https://base-sepolia.example/v2/key", "C:\\Users\\someone", "D:/lab/state", "-----BEGIN PRIVATE KEY", "a".repeat(64)]) {
      expect(scanTraceText(JSON.stringify({ secret })), secret.slice(0, 12)).not.toBeNull();
      expect(validateTrace(built, { text: `${serializeTrace(built)}${JSON.stringify(secret)}` })).toMatchObject({ ok: false, reason: "unsafe_text" });
    }
  });
});

describe("ADR-069 — per-key vocabularies and canonical bytes", () => {
  const shapes = ["https:rpc.internal.invalid:8545", "C:secrets.json", "lab-password-2026", "10.0.0.5:8545", "AKIAIOSFODNN7EXAMPLE"];

  it("withholds a URL, a path, a password or a key shape under every allowlisted key", () => {
    for (const value of shapes) {
      const projected = projectEventData({ reason: value, outcome: value, owner: value, observedAt: value });
      expect(projected.data, value).toEqual({});
      expect(projected.omittedFields, value).toBe(4);
    }
  });

  it("keeps the codes the writers actually emit", () => {
    const projected = projectEventData({ reason: "checkpoint_not_reached", control: "drop_response",
      checkpoint: "worker_after_claim", outcome: "response_dropped", executionState: "QUEUED",
      paymentState: "SETTLED", releasedBy: "operator", owner: "w43d6c9c49176-1",
      observedAt: "2026-11-08T03:31:52.060Z", exitSignal: "SIGKILL", generation: 2, final: true });
    expect(projected.omittedFields).toBe(0);
    expect(Object.keys(projected.data)).toHaveLength(12);
  });

  it("refuses a file whose event data holds one of those values", () => {
    const bad = copy(trace());
    bad.events[0]!["data"] = { reason: "lab-password-2026" };
    expect(validateTrace(bad)).toMatchObject({ ok: false, reason: "shape", at: "events[0].data.reason" });
  });

  it("refuses bytes that are not exactly what the parser would write", () => {
    const text = serializeTrace(trace());
    expect(validateTrace(JSON.parse(text), { text }).ok).toBe(true);
    const duplicate = text.replace('"seq":1', '"seq":0,"seq":1');
    expect(validateTrace(JSON.parse(duplicate), { text: duplicate })).toMatchObject({ ok: false, reason: "not_canonical" });
    const pretty = JSON.stringify(JSON.parse(text), null, 2);
    expect(validateTrace(JSON.parse(text), { text: pretty })).toMatchObject({ ok: false, reason: "not_canonical" });
  });
});

describe("pnpm trace:validate", () => {
  const run = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });

  it("exits 0 for a valid export and 1 with the rule for an invalid one, never printing values", () => {
    const valid = join(scratch, "valid.json");
    writeFileSync(valid, serializeTrace(trace()));
    const ok = run("--", valid, "--run", RUN);
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout).toContain(`valid ${TRACE_SCHEMA_VERSION} run ${RUN}`);

    const tampered = copy(trace());
    (tampered.events[0]!["data"] as Record<string, unknown>)["authorizationNote"] = "SECRETVALUE";
    const invalid = join(scratch, "invalid.json");
    writeFileSync(invalid, JSON.stringify(tampered));
    const bad = run(invalid);
    expect(bad.status).toBe(1);
    expect(bad.stdout).toBe("trace:validate: invalid (unlisted_field at events[0].data)\n");
    expect(bad.stdout + bad.stderr).not.toContain("SECRETVALUE");

    expect(run(valid, "--run", OTHER_RUN).status).toBe(1);
    writeFileSync(join(scratch, "broken.json"), "{");
    expect(run(join(scratch, "broken.json")).stdout).toContain("not_json");
    expect(run().status).toBe(2);
  });

  it("refuses a file whose bytes are not canonical", () => {
    const text = serializeTrace(trace());
    const smuggled = join(scratch, "smuggled.json");
    writeFileSync(smuggled, text.replace('"seq":1', '"seq":0,"seq":1'));
    const refused = run("--", smuggled, "--run", RUN);
    expect(refused.status).toBe(1);
    expect(refused.stdout).toContain("not_canonical");
  });
});
