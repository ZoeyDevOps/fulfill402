# 07 — Testing and reproducible scenarios

## Evidence hierarchy
1. Unit tests establish pure validation/transition behavior.
2. Real Postgres integration tests establish transaction and concurrency invariants.
3. Deterministic simulated payment tests establish application behavior around a controlled boundary.
4. Official SDK contract tests establish actual encoding/types/client integration.
5. Explicit funded Base Sepolia runs establish real testnet settlement behavior.
6. Playwright and a fresh-clone check establish the reviewer experience.

These are distinct. A fake facilitator success is not chain settlement. A UI animation is not proof of a worker crash.

## Unit coverage
Canonical input/report bytes; SHA-256 binding; exact atomic amount comparison; supported-network policy; error mapping; state transition guards; redaction allowlist; trace parser/version checks; retry decision logic; frontend status projections.

Avoid superficial tests that merely mirror implementation. Focus on observable invariants.

## Postgres integration coverage

| ID | Test | Pass condition |
| --- | --- | --- |
| T01 | 20 concurrent creates with same key/body | One order and one intent; same returned ID |
| T02 | Same key with altered body | 409 before payment |
| T03 | One authorization with changed idempotency key/order | No second binding or admission |
| T04 | Confirmation recorded then admission transaction aborted | Durable unresolved row later reconciles into one admission |
| T05 | Crash after paid admission before queue publication | Outbox dispatch resumes |
| T06 | Crash after queue publication before outbox completion | Duplicate notification cannot publish another result |
| T07 | Worker killed before result transaction | No partial final result; later attempt completes |
| T08 | Old generation finishes after new generation | Old publication rejected |
| T09 | Completed order receives another queue delivery | Original result and hash retained |
| T10 | Concurrent events with delayed transaction | Cursor stream loses no committed event |
| T11 | API/worker/buyer restart with same volumes | Order, journal, payment, and result preserved |
| T12 | Invalid/missing credential | No result, trace, or fault-control access |
| T13 | Preflight/HEAD request | No settlement or execution |
| T14 | Unresolved payment and impatient buyer retry | No new authorization; no work admitted prematurely |
| T15 | Seeded tokens/signatures in internal data | No secret appears in logs, export, replay bundle |
| T16 | Wrong chain/asset/recipient/amount | Rejected before signing or before dispatch |
| T17 | Exhausted worker attempts | Visible FAILED state; payment still SETTLED |
| T18 | Incomplete RPC evidence or nonce-used alone | Outcome stays UNRESOLVED |
| T19 | Simulation restarts | Separate persisted simulated-settlement journal supports recovery |
| T20 | Fresh migration and upgrade path | Compatible schema and retained trace versions |

T04 is not the same as F1: it covers the dangerous transfer-to-database gap internally. The four public scenarios stay fixed.

## Scenario fixtures and synchronization
Use named barriers persisted in lab_checkpoints:
- after_intent_commit;
- after_authorization_binding;
- after_settlement_observed_before_admission_commit;
- after_admission_commit_before_http_response;
- worker_after_claim;
- worker_before_result_commit.

The harness waits for the checkpoint with a timeout, arms a one-shot fault, then releases it. Never rely on “sleep two seconds and hope the worker is there.”

An abrupt worker kill is performed by the fixed supervisor. Record child PID/generation and actual exit. The supervisor remains alive so F4 can start a new child.

## Four scenario recipes
**F1:** Start run; create one buyer intent; arm response drop; purchase; observe disconnected client; buyer queries same order; report completes; confirm one authorization and one credited settlement.

**F2:** Start run; buyer journals one intent and authorization; dispatch two copies concurrently; confirm same order and payment binding; confirm one published report.

**F3:** Start run; pay and admit; wait worker_after_claim; supervisor kills child; confirm no final result and an actual process exit. Payment remains settled.

**F4:** Continue F3; click restart/recover; wait documented queue recovery bound; confirm a newer generation publishes the expected report. Then repeat the exercise with documented service restart using retained volumes.

Each scenario exports a safe trace and an assertion summary.

**M4 runner.** `pnpm lab:scenarios` (headless; needs `F402_TEST_ADMIN_URL` for a disposable PostgreSQL 17) runs `apps/api/test/integration/scenarios.test.ts`: real API, worker supervisor and buyer processes, one fresh database per scenario, driven only through the `/api/lab` controls. It writes `docs/evidence/m4-scenario-<F>.json` (`fulfill402.scenario.v1`: outcome, identifiers, measured durations, named checks), validated by the evidence allowlist and checked against the lab's secrets. F4 has two summaries: a new child under the same supervisor, and a full API and worker restart on the retained database and buyer state. The documented recovery bound is heartbeat 10 s + monitor 5 s + retry delay 1 s + 10 s child start (26 s), plus 30 s for a full restart ([ADR-054](M4_DECISIONS.md)). The same suite runs in `pnpm test:integration` without writing files. Results: [m4-scenarios.md](evidence/m4-scenarios.md).

## Simulated settlement persistence
The simulator writes a separate simulated_settlements table in its own committed transaction before the application's paid-admission transaction. This models an external-success/local-write-failure boundary and survives API restart. It is deliberately not evidence of a blockchain transfer.

## Real testnet checks
Require explicit PAYMENTS_MODE=base-sepolia, a funded low-value test wallet, verified asset/facilitator/RPC, and operator opt-in. Never run automatically on forks.

Capture a real challenge, valid signed request, receipt/transaction hash, expected token transfer, confirmation depth, recovered order, and final result hash. Keep signatures and credentials private.

Run at least one actual settlement + interrupted DB admission recovery. If provider limitations prevent reliable reconciliation, real mode is blocked; document the limitation instead of masking it with simulation.

## UI and accessibility
Playwright tests button enablement at valid checkpoints, status text, timeline ordering, reconnect, keyboard navigation, empty/error states, read-only replay, and absence of live network calls in the static replay.

Do not use color alone for payment state. Support reduced motion. Status counters must come from recorded/real events and state, not timers that invent progress.

## CI policy
PR CI: formatting/lint/typecheck, unit tests, Postgres integration/scenarios, build, Playwright smoke, and secret scan. Use an isolated test database and deterministic fixtures. Fail on unhandled rejections and leaked services.

Manual testnet evidence is separate from deterministic CI. Record skip/block reasons, SDK versions, and run timestamps.

## Performance evidence
Report measured durations and time-to-recovery from actual runs with machine/profile details. Do not invent throughput, p95 latency, “instant” recovery, or 100% reliability claims. Recovery target for the local demo is <=45 seconds after an eligible worker retry; M0 must verify the actual pg-boss monitor/expiry settings allow it.

M0 measured kill-to-redelivery with real child processes against Postgres 17.11 ([ADR-021](M0_DECISIONS.md)): pg-boss's default 60 s supervise/monitor intervals miss the target; the [M0 queue configuration](M0_TOOLKIT.md#queue-configuration-measured-at-m0) meets it. Measured values and machine details are in [compatibility evidence](evidence/compatibility.md). These are single-machine lab measurements, not performance claims.

