# M3a durable execution status

M3a (the first half of M3: paid admission with the outbox, dispatch to pg-boss, worker generations and fenced execution) is implemented on task branch `agent/fulfill402-m3a-0057`, based on `main` at `d59d30a578d89d0399882cf0d0235f0441f5f463` (M0–M2 merged). It awaits the conductor's decision on migration 0002 ([BLOCKED.md](BLOCKED.md)), review and owner integration; nothing here implies acceptance, merge or release. M3b (reconciler, chain evidence, result reads, restart and upgrade proofs) is not started. Decisions: [ADR-042 to ADR-046](docs/M3_DECISIONS.md). Earlier records: [M2](M2_STATUS.md), [M1](M1_STATUS.md), [M0](M0_STATUS.md).

## Delivered
1. **Admission outbox with paid state.** Unchanged from M2: `PurchaseService.admit` commits `SETTLED`, `QUEUED`, one outbox row and the events in one transaction, enforced by the deferred schema checks. T04 still passes.
2. **Outbox dispatch** (`apps/worker/src/dispatcher.ts`, `openReportQueue` in `packages/db/src/queue.ts`): claim with a lease, publish with no transaction open, acknowledge in a short run transaction; the outbox row id is the job id; failed publication backs off.
3. **Generations, attempts, pure computation, fenced publication** (`apps/worker/src/executor.ts`): every delivery claims a generation under the order lock and only for a `SETTLED` payment, computes outside transactions, and publishes only while current. Exhausted attempts end `FAILED`; the payment stays `SETTLED`.
4. **Exhaustion sweep** (`ExhaustionSweeper`, same file) and **migration `0002_pre_claim_failure`** (only adds `QUEUED -> FAILED`). The assignment reserved migration work for M3b, so the migration is a proposal awaiting the conductor's authorization ([BLOCKED.md](BLOCKED.md)). The worker host (`main.ts`) runs dispatch, the sweep and pg-boss supervision; the fixed child (`child.ts`, `consumer.ts`) executes.

## Defects closed (tests in `apps/api/test/integration/execution.test.ts`, real Postgres 17 and real pg-boss)
| Defect | Test | Proof it fails without the fix (run here, then reverted) |
| --- | --- | --- |
| D4 pre-claim exhaustion strands a paid order | "D4: a real pg-boss job exhausted before any claim committed…": three deliveries fail inside the claim transaction, the job ends `failed`, the order is still `QUEUED`/gen 0 with `DELIVERED` outbox; the sweep fails it once (`queue_exhausted_before_claim`), payment `SETTLED`; a waiting job is never treated as exhausted; a late delivery is `not_executable` | sweep without the `QUEUED` branch: `expected [] to deeply equal [ { …(2) } ]` |
| D5 stale notification fails a newer generation | "D5: an exhausted original notification cannot fail a newer generation paused before publication": the sweep observes the exhausted original at gen 1 and pauses; a duplicate claims gen 2 and pauses before publication; the sweep returns `fenced`; a fresh pass ignores it (its job is `active`); gen 2 publishes, no `order.failed` | without the lock-time generation/job fence: sweep returned `failed_after_claim`; with outbox-driven candidates (the old selection): fresh pass returned a candidate instead of `[]` |
| D6 real process death | "T07 … records the real exit…": a forked child running the production consumer stops at committed `worker_after_claim` (attempt `RUNNING`, job `active`), is SIGKILLed and its exit recorded; the supervising queue retries after heartbeat loss; a second child claims gen 2 (`queue_retry_count` 1) and publishes the golden bytes; attempts `1:ABANDONED,2:SUCCEEDED`, one result, job `completed`; about 17.5 s per run | new test (no earlier real-kill proof existed) |

## Review round 1 fixes
| Finding | Fix | Regression (fails on the reviewed commit `0b3ae3f`, run here) |
| --- | --- | --- |
| The consumer skipped execution without an outcome observer: `options.onOutcome?.(delivery, await executor.deliver(delivery))` does not evaluate its arguments when `onOutcome` is absent, so the job completed with nothing executed | `apps/worker/src/consumer.ts` awaits `executor.deliver` unconditionally, then notifies the optional observer | "the worker consumer executes every delivery even when no outcome observer is passed" (production `startConsumer`, real job): on `0b3ae3f`, the job completed in 0.5 s and the order was still `QUEUED` |
| The sweep cursor kept `created_at` as a JavaScript `Date` (milliseconds), so a row with sub-millisecond digits was selected again on every pass | the cursor is PostgreSQL's exact microseconds since the epoch, computed in SQL and kept as a string | "pages through open orders by exact timestamps…" (batch 1, two older open orders, a real exhausted job behind them): the third pass recovers it and the walk wraps; on `0b3ae3f` the third pass returned `[]` |
| Migration 0002 added despite M3b owning migration work | escalated, not resolvable by the implementer | [BLOCKED.md](BLOCKED.md): on the base schema the sweep fails with `orders state QUEUED -> FAILED is not allowed` (F4003) |

Also passing: T05 (crash before publication), T06 (crash after publication: no second job, duplicate gives `already_completed`), T08 (older generation released after a newer one published), T09 (duplicate queue delivery after completion keeps bytes, hash, `created_at`, generation), T17 (three failing attempts, `FAILED`, payment `SETTLED`, one `order.failed`), an unsettled payment never starts work (real queue and direct delivery: no attempt, generation 0), T04 (M2 suite).

## Validation actually run
Windows 11, Node **24.19.0** (the repository requires 24.22.0), pnpm 12.14.0, PostgreSQL 17 in a disposable `postgres:17` container (`postgres@sha256:3b0cda93be7c8dba2ed484d19393d93845dc3dafb88973e248ba8e6d99d784e1`) on 127.0.0.1; `pnpm lab:up` was not used.
- `pnpm install --frozen-lockfile`: exit 0; then `pnpm install --offline` after adding the `@fulfill402/report` workspace dependency to the worker (lockfile: link only).
- `pnpm typecheck`, `pnpm build`: exit 0.
- `pnpm test`: **exit 1** — only `scripts/lab` `doctor.test.ts` "runs end to end", because `lab:doctor` reports `Node.js >=24.22.0 <25 is required` on this host. With `--no-bail`: 232 passed, 1 failed (that test), 7 skipped (platform skips, as in M2).
- `pnpm test:integration`: exit 0 — db 39, worker 3, payments 2, api 37 (12 new); 81 tests. These counts and the gates above were rerun after the review round 1 fixes.
- Not run: Docker Compose / `lab:up`, Playwright, Linux or Node 24.22, live or funded Base Sepolia.

Updated existing assertions (no test removed or loosened): schema version 1 → 2 and the migration list/history/applied counts (migration and CLI suites now cover both files; the "ahead of code"/"broken"/"gap" fixtures moved to versions 3–4), milestone `M3a`, `execution: "durable"` and the new notice text.

## Open risks (probe these)
- **Migration 0002 — authorized (conductor, 2026-11-05).** The transition is M3a work; the retained-data
  upgrade proof stays M3b's (D8/T20). See [BLOCKED.md](BLOCKED.md) and the independent harness in
  [docs/evidence/m3a-integration-4073b3a.md](docs/evidence/m3a-integration-4073b3a.md).
- **Why D6 first failed (resolved).** Its first three runs timed out with the job `completed`, the order `QUEUED` and no attempt. The cause was the consumer defect above: the test child passed no observer, so nothing executed. I then added an observer to the child for diagnosis, which hid the defect, and called it unexplained. The production child always passed one. Fixed, with a regression test.
- The upgrade of retained 0001 data through `0002` is not proven here (M3b, D8/T20); the existing migration suites pass.
- A `failed` job whose order a pending duplicate notification could still have completed is failed anyway (ADR-045). A `missing` job (purged by pg-boss retention) leaves the order as it is.
- Dispatch lease 30 s; one worker host per database is assumed. Job-id deduplication holds only while pg-boss retains the job.

## Left for M3b
Settlement reconciler and fair scheduling (D3), RPC chain evidence and its wiring (D1, D2), result reads, the process-restart proof (D7/T11), the retained-data upgrade proof (D8/T20) and T10/T18/T19.
