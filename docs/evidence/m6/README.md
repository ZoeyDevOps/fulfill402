# M6 evidence index (slice M6a)

Everything here was produced on 8 November 2026 from the code at **`8e2c65f7a48fae42e1809d1871b4ccd2222081c7`** on `agent/fulfill402-m6a-0417`. Its parent is the M5 merge `3943986` (PR #7). The commit that adds this index changes only documentation and evidence. It is the M6a slice of M6 (items 1, 3 and 7), so the milestone is **not complete**. All of it is **simulated-payment** evidence and none of it is chain evidence. Every timing comes from one Windows host and is not a performance claim.

## Environment (recorded, not planned)

| Item | Value |
| --- | --- |
| Host | Windows 11 Pro 10.0.26200, x64 |
| Node / pnpm | 24.22.0 / 12.14.0 (the pinned gate toolchain first on `PATH`; the declared engine range is met for the first time — M4/M5 ran on 24.19.0) |
| Database | Disposable `postgres:17` Docker container on a loopback port, tmpfs data, random admin password kept in an ignored file and never printed. Every suite creates and drops its own databases |
| Browser | Chromium (Playwright 1.64.1) only |
| Payment mode | `simulated` only. `AVAILABLE_PAYMENT_MODES` unchanged |

## Commands and results at `8e2c65f`

| Command | Exit | Result |
| --- | --- | --- |
| `pnpm install --frozen-lockfile` | 0 | lockfile unchanged |
| `pnpm typecheck` | 0 | 11 workspace projects |
| `pnpm build` | 0 | typecheck + Vite build |
| `pnpm test` | 0 | 267 passed, 7 skipped, 24 files. The skips are platform-gated: 3 in `scripts/lab` (Docker CLI/image-stage rehearsal gates) and 4 in `apps/buyer` (POSIX file modes, symlinks and graceful SIGTERM are unavailable on Windows). A skip is not a pass |
| `pnpm test:integration` (with `F402_TEST_ADMIN_URL`) | 0 | 116 passed in 19 files. These include the new `export.test.ts` (2) and the four scenarios |
| `pnpm test:e2e` | 0 | 4 passed (Chromium, 1 worker). Summary: [`8e2c65f/playwright-summary.json`](8e2c65f/playwright-summary.json) |
| `F402_SCENARIO_EVIDENCE_DIR=docs/evidence/m6/8e2c65f pnpm lab:scenarios` | 0 | 4 passed, 37 s. This is the recorded run; its files are below |
| `pnpm trace:validate -- docs/evidence/m6/8e2c65f/trace-<S>.json --run <runId>` ×5 | 0 ×5 | `valid fulfill402.trace.v1 … seq 1..N`, N = 16, 14, 14, 21, 19 (F1, F2, F3, F4 restart-worker, F4 full-restart) |
| `pnpm trace:validate -- docs/evidence/m6/8e2c65f/trace-F1.json --run 00000000-0000-4000-8000-000000000000` | 1 | `invalid (foreign_run at file.runId)` |
| `pnpm trace:export` | 2 | usage |
| `pnpm trace:export -- 00000000-0000-4000-8000-000000000000` (no lab state) | 1 | `local settings are missing; run pnpm lab:init first` |

A first `lab:scenarios` run in the same sequence also exited 0 (4 passed). It recorded `treeClean: false`, because `pnpm test:e2e` rewrites the tracked M5 screenshots and `docs/evidence/m5/playwright-summary.json`. Those files were restored from git, the e2e summary was kept here, and the scenarios were run again on a clean tree. Only the second run's files are kept.

**Not run in this slice:** `pnpm trace:export` against a live lab, because it needs `lab:init` + `lab:up` (Compose), which has never been run for this project. The export route it calls *is* exercised over real HTTP by `export.test.ts` and by every scenario. Also not run: Compose/`lab:up`, Firefox/WebKit, Linux, assistive technology, and the funded Base Sepolia path (blocked; see [M6_STATUS.md](../../../M6_STATUS.md)).

## Item 1 — F1–F4 in simulated mode, real processes, named barriers

Each `scenario-*.json` (schema `fulfill402.scenario.v1`) records `revision: 8e2c65f…`, `treeClean: true`, `outcome: passed` and every check. The API, the worker supervisor with its fixed child, and the buyer CLI are real child processes on real PostgreSQL. They are driven only through the authenticated loopback lab routes and the named checkpoint barriers.

| Scenario | Checks | What passed (the assertion names in the file) | One-host timing |
| --- | --- | --- | --- |
| [F1](8e2c65f/scenario-F1.json) dropped response | 11/11 | admission committed (payment SETTLED, outbox 1) at `after_admission_commit_before_http_response` before the drop; the barrier released once, the second release refused and recorded; the buyer observed the disconnect, then **recovered the same order**; the golden report was served with its ETag; one payment, one credited settlement, one order, one result; controls guarded (no session, buyer bearer, foreign Origin and Host, non-JSON, unknown field, oversized); lab controls only in the lazy chunk; trace exported and valid | purchase → completed 1013 ms |
| [F2](8e2c65f/scenario-F2.json) duplicate submission | 9/9 | two concurrent copies of one journaled authorization; **one order, one payment binding, one credited settlement, one published result** with the golden hash; buyer/originless mutations refused; old claim route absent; the operator consumed the control exactly once; trace exported and valid | purchase → completed 1483 ms |
| [F3](8e2c65f/scenario-F3.json) worker kill | 8/8 | the supervisor killed the child at `worker_after_claim` and **recorded its actual exit** (child pid, signal or nonzero code); the child is gone and the supervisor alive; no result, order RUNNING, attempt `1:RUNNING`, payment still SETTLED; the barrier was consumed by the kill; the exported trace has `worker.process_exited` and no `result.published` | — |
| [F4 restart-worker](8e2c65f/scenario-F4-restart-worker.json) | 7/7 | restart accepted and applied; a new child (sequence 2) started; **generation 2 published** after `1:ABANDONED`; the expected report; one result, one settlement; in the trace the exit precedes publication | kill → published 15 189 ms (bound 26 000) |
| [F4 full restart](8e2c65f/scenario-F4-full-restart.json) retained state | 8/8 | killed at the claim, then API and worker processes stopped and restarted on the **retained database and buyer state** (new API, worker and child pids); generation 2 published; the buyer recovered the same COMPLETED order; one order, result and settlement; exit precedes publication in the trace | kill → published 12 031 ms (bound 56 000) |

M4's `m4-scenario-*.json` files are the historical record and are not this evidence.

## Item 3 — sanitized traces

- [`trace-F1.json`](8e2c65f/trace-F1.json), [`trace-F2.json`](8e2c65f/trace-F2.json), [`trace-F3.json`](8e2c65f/trace-F3.json), [`trace-F4-restart-worker.json`](8e2c65f/trace-F4-restart-worker.json), [`trace-F4-full-restart.json`](8e2c65f/trace-F4-full-restart.json): the exact bytes `GET /api/runs/:id/export` returned to the operator at each summary's point. They are validated in the suite, checked there against the lab's buyer token, operator code, database password, session cookie and journaled authorization, and revalidated above with `trace:validate`. F3 and F4 restart-worker are one run exported at two points.
- Contract and tests: [ADR-066](../../M6_DECISIONS.md) and [docs/05](../../05_API_AND_EVENTS.md#trace-export-shipped-in-m6a-adr-066). `packages/contracts/test/unit/trace.test.ts` covers the shared allowlist (a field not in it is dropped and counted), version mismatch (file and event), oversize, foreign run id (event and expected run), out-of-sequence, duplicate and gapped seq, count mismatch, mode mismatch, a key-shaped entity id, seeded secrets in the bytes, and the CLI's exit codes. `apps/api/test/integration/export.test.ts` seeds signatures, a Bearer token, a session cookie, a private key, a private RPC URL, Windows and POSIX local paths, the bootstrap code and a PEM header straight into committed event rows, bypassing the write guard. None of them, their key names, or the live session value appears in the response. It also shows that missing, buyer, forged and revoked credentials and a malformed id get a 404 identical to an unknown run's.
- Secret scan of this directory and `apps/web/dist` after the build (15 files): no database password, `f402_buyer_`/`f402_session_` value, scenario token or code, local path or PEM block. The bundle contains only the payload tripwire's own rule literals (`/\bbearer\s+\S/`, `/-----BEGIN /`) and React's public `https://react.dev/…` and `http://www.w3.org/…` strings. No screenshot is added in this slice.
