# M6 evidence index (slices M6a and M6b)

Two slices, each tied to its own code revision. **M6 is not complete**: playbook item 2 (funded Base Sepolia) is blocked on owner authorization. The [M6b section](#m6b--static-replay-static-only-proof-and-walkthrough-code-revision-a1415a2) is at the end; the M6a sections are unchanged.

The M6a evidence (from "Environment" to "Item 3") was produced on 8 November 2026 from the code at **`8e2c65f7a48fae42e1809d1871b4ccd2222081c7`** on `agent/fulfill402-m6a-0417`. Its parent is the M5 merge `3943986` (PR #7). The commit that adds this index changes only documentation and evidence. It is the M6a slice of M6 (items 1, 3 and 7), so the milestone is **not complete**. All of it is **simulated-payment** evidence and none of it is chain evidence. Every timing comes from one Windows host and is not a performance claim.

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

## M6b — static replay, static-only proof and walkthrough (code revision `a1415a2`)

Produced on 9 November 2026 local time (CET, UTC+1) from the code at **`a1415a2aa59c2ba194320ed6734ff6d5a5010c7b`**; the recorded files are stamped `2026-11-08T23:31Z` and `2026-11-08T23:32Z`, which is just after midnight local on `agent/fulfill402-m6b-2319`, based on `main` at `0a8a949` (PR #9). The commit that adds this section changes only documentation and evidence. Same host, toolchain and browser as M6a. The database is a disposable `postgres:17` container (17.11) on a loopback port with tmpfs data and a random password that was never printed or kept. The replay reads the five M6a traces recorded at `8e2c65f`: everything it shows is **simulated-payment** evidence and none of it is chain evidence.

### Commands and results at `a1415a2`

| Command | Exit | Result |
| --- | --- | --- |
| `pnpm install --offline --frozen-lockfile --ignore-scripts` | 0 | lockfile up to date |
| `pnpm typecheck` | 0 | 11 workspace projects |
| `pnpm build` | 0 | |
| `pnpm test` | 0 | 290 passed, 7 skipped, 27 files. These are the same 7 platform-gated skips as M6a. The web package has 31 tests, including `replay-data` (9), `replay-view` (7) and `replay-bundle` (1) |
| `pnpm test:integration` (with `F402_TEST_ADMIN_URL`) | 0 | 121 passed in 20 files, including `trace-export-cli.test.ts` (4) and `export.test.ts` (3) |
| `pnpm --filter @fulfill402/api exec vitest run test/integration/trace-export-cli.test.ts test/integration/export.test.ts` | 0 | 7 passed. This is the first run of the `trace:export` subprocess test on PostgreSQL: write, `trace:validate`, revoke, unknown run, refused login and missing settings |
| `pnpm test:e2e` | 0 | 4 passed. The summary went to its unchanged default `docs/evidence/m5/playwright-summary.json`. The rewritten tracked M5 files were restored from git and not committed |
| `pnpm test:replay` | 0 | replay build, then 3 passed (`static-only`) |
| `pnpm replay:build`, then `F402_REPLAY_EVIDENCE_DIR=docs/evidence/m6/a1415a2 F402_WALKTHROUGH_DIR=docs/evidence/m6/a1415a2/walkthrough pnpm --filter @fulfill402/web exec playwright test --config test/replay/playwright.config.ts` | 0 / 0 | 4 passed in 2.0 min (3 static-only and the walkthrough). This is the recorded run; its files are listed below |
| `M1_EVIDENCE_DIR=<absolute>/docs/evidence/m6/a1415a2 pnpm --filter @fulfill402/web exec vitest run test/unit/replay-bundle.test.ts` | 0 | 1 passed; writes `replay-bundle.json` |
| `pnpm trace:validate -- docs/evidence/m6/8e2c65f/trace-<S>.json` ×5 | 0 ×5 | 16, 14, 14, 21 and 19 events: the inputs of the replay, unchanged |
| `ffprobe` and `sha256sum` on `walkthrough.webm` | — | VP9, 1280×720, container duration 111.76 s. The SHA-256 equals the one in `walkthrough.json` |

`pnpm replay:preview` (`apps/web/replay/{preview,serve}.ts`, unchanged since `9fe0e58`) was run by hand at `9fe0e58`. `--port 12` and an unknown option exit 2. A served build answered 200 for `/fulfill402/`, 301 for `/fulfill402`, 404 for `/api/runs` and for a `%2e%2e` traversal, 400 for a malformed escape and 405 for `POST`.

**Not run in M6b:** `pnpm lab:scenarios` (no scenario, API or worker code changed; the replay's inputs are the `8e2c65f` traces revalidated above), Compose/`lab:up`, and `trace:export` against a live lab. The CLI subprocess test drives the real CLI against the integration harness's loopback API instead. Also not run: a GitHub Pages publication, so the subpath behavior is proved only under the local `/fulfill402/` base. Firefox/WebKit, Linux and assistive technology were not run. The funded Base Sepolia path is blocked (item 2).

### Item 4 — static replay

`apps/web/replay/` is a separate Vite root and entry (`pnpm replay:build` → `apps/web/build/replay/`) with a relative base. It has no environment prefix the lab sets, no env files, no proxy and no source maps.

- At build time, `replay:build` revalidates each committed trace on its exact bytes and copies it unchanged to `traces/<id>.json`, next to a `fulfill402.replay-manifest.v1` manifest. A tampered, unreadable, outside-`docs/evidence` or mislabelled source fails the build.
- In the browser, a trace is validated again before use and reaches the shared `EventTimeline`/`EventInspector` only through `recordedSource` (ADR-057).
- Loading, unavailable (failed load), invalid and empty runs are distinct states. After the M6b follow-up, the player and its accessible scrubber label use the loading, unavailable or invalid state label while the total is unknown; only a validated empty run shows "Showing 0 of 0 events" and a total of 0. An unknown scenario also keeps its own label.
- The labels are "Recorded run — read only" in every state and "SIMULATED PAYMENTS — not chain evidence" per scenario; a verified testnet run would get a separate label. The player has play, pause, step and scrub controls, plus jump-to buttons for the scenario moments. Navigation uses `#<id>`.

### Item 5 — no live API, payment or RPC request

- [`replay-playwright-summary.json`](a1415a2/replay-playwright-summary.json) records the four Chromium tests with their request attachments. The served page requested only `/fulfill402/`, two hashed assets, `traces/index.json` and the five traces, with zero violations.
- The guard records and aborts any non-GET, foreign-origin, `/api/` path, query or non-static request. It routes every WebSocket without connecting it to a server, including WebSockets from pages opened before the guard.
- Two negative controls show the guard is not vacuous. A probe context has its API, query, foreign-origin and `POST` requests blocked and recorded. The page fixture's WebSocket is recorded and blocked, and the server sees no upgrade. Without the round-1 fix, this test was red (0 violations).
- Failed, invalid and empty states: [`replay-02-invalid.png`](a1415a2/replay-02-invalid.png). The loaded view: [`replay-01-loaded.png`](a1415a2/replay-01-loaded.png). At 390 px: [`replay-03-narrow.png`](a1415a2/replay-03-narrow.png), with no horizontal overflow.
- Production-bundle scan, [`replay-bundle.json`](a1415a2/replay-bundle.json):
  - The build had 6 seeded secret-shaped environment values present. Results: 9 files, 1 script, no source map, no `lab-controls` chunk, none of the 6 seeded values, and no `/api/`, `VITE_`, `F402_PUBLIC_UI_`, `DATABASE_URL`, `postgres://`, `pg-protocol`, `SCRAM-SHA-256`, `127.0.0.1` or `localhost`.
  - No credential-shaped value was found.
  - The only URL hosts are the identifier constants `react.dev`, `www.w3.org` and `json-schema.org`, which are never fetched.
  - The CSP meta has `connect-src 'self'`, and every reference is `./assets/…`.
  - All 5 traces are valid (84 events) and none has a sensitive key name.

### Item 6 — the walkthrough

[`walkthrough/walkthrough.webm`](a1415a2/walkthrough/walkthrough.webm) (13 187 727 bytes, SHA-256 `f647e792dee966d801ab12bc9450f60341af2f154b0ba04bd17e1d16d842b0cd`, VP9 1280×720) and [`walkthrough/walkthrough.json`](a1415a2/walkthrough/walkthrough.json).

It was recorded by driving the built static replay served on 127.0.0.1 under `/fulfill402/`. No API, database, worker or RPC was running, and there were 0 request violations. A caption on every segment names the scenario and run and says SIMULATED.

**Historical recording duration (v1):** `durationMs` is **102 566 ms** of wall clock from page creation to browser-context close. `ffprobe` reports a **111.76 s** container duration. Both are within 90–120 s. The segment offsets below are measured from page creation, not taken from video timestamps. The M6b follow-up recorder writes `fulfill402.walkthrough.v2`: `durationMs` now comes from `ffprobe format.duration` on the saved video and must be 90–120 s; `wallClockDurationMs` is separately labelled, and `segmentOffsetsMeasuredBy` explicitly says the offsets are wall clock, not video timestamps. The walkthrough project needs `ffprobe` and `ffmpeg` on `PATH`; its regression trims this historical video to a temporary one-second fixture and requires the same media-duration guard to reject it, even with 102 566 ms of wall clock. No trimmed video is committed.

| # | Segment | Scenario · run | Same run as | Offset (s) |
| --- | --- | --- | --- | --- |
| 1 | introduction | — | — | 0.1–14.1 |
| 2 | F1 purchase | F1 · `b97797c0` | — | 14.1–27.2 |
| 3 | F1 response loss | F1 · `b97797c0` | 2 | 27.2–43.3 |
| 4 | F2 deduplication | F2 · `02dd2730` | — | 43.3–58.5 |
| 5 | F3 worker exit | F3 · `b665b211` | — | 58.5–72.7 |
| 6 | F4 restart and recovery | F4-restart-worker · `b665b211` | 5 | 72.7–91.8 |
| 7 | close (funded Base Sepolia not shown: blocked) | — | — | 91.8–101.9 |

Segments 2–6 have provenance `simulated` and revision `8e2c65f`. F3 and F4 restart-worker are one run, exported at two points. The first M6b recording (at `9fe0e58`) was written outside the repository and is superseded by this one.
