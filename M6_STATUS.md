# M6 real evidence and static replay status (slices M6a and M6b merged; M6 not complete)

**M6b (9 November 2026)** delivers items 4, 5 and 6 and a subprocess test of `pnpm trace:export`. It is on task branch `agent/fulfill402-m6b-2319`, based on `main` at `0a8a949` (PR #9). The tested code revision is `a1415a2`; the commit after it adds only documentation and evidence. It was merged as PR #10 (merge commit `5231a36`, 10 November 2026); its documentation correction was merged as PR #11 (`2297f21`). **Item 2 stays blocked**, so M6 is still not complete. The M6b details are in the [M6b section](#m6b--items-4-5-and-6-at-a1415a2) below; the M6a text after the item table is unchanged.

M6a (items 1, 3 and 7) is implemented on task branch `agent/fulfill402-m6a-0417`, on top of the M5 merge `3943986` (PR #7). The tested code revision is `8e2c65f`; the commit after it adds only documentation and evidence. M6a was merged as PR #8 (`5596036`), and its follow-up as PR #9 (`0a8a949`). After M6a, items 2, 4, 5 and 6 were open. M6b delivers 4, 5 and 6; item 2 is still blocked. Nothing in this M6a paragraph implies acceptance of M6a or a release.

**Release scope (M7, ADR-070).** v0.1.0 is simulation-only: every payment in this repository comes from the simulated adapter, no funded Base Sepolia purchase has been made, and no verified-testnet, mainnet, audited or broad-compatibility claim is made (ADR-070). Item 2 remains open and owner-gated (owner: Zoey); see [docs/M7_DECISIONS.md](docs/M7_DECISIONS.md).

- Decisions: [ADR-066 and ADR-067](docs/M6_DECISIONS.md).
- Evidence index: [docs/evidence/m6/README.md](docs/evidence/m6/README.md). Files: [docs/evidence/m6/8e2c65f/](docs/evidence/m6/8e2c65f/).

## Items

| # | Playbook item | Outcome |
| --- | --- | --- |
| 1 | Run and record F1–F4 in simulated mode | **Recorded at `8e2c65f`.** `pnpm lab:scenarios` exit 0 (4 tests). Five summaries carry `revision`, `treeClean: true` and every check passed (F1 11/11, F2 9/9, F3 8/8, F4 restart-worker 7/7, F4 full restart with retained state 8/8). This is simulated-payment evidence on real processes and PostgreSQL 17, not chain evidence |
| 2 | Funded Base Sepolia verification and settlement-to-DB recovery | **Blocked — not attempted.** It needs the owner's explicit authorization to fund and use a Base Sepolia buyer wallet and to select a facilitator and RPC endpoint (testnet ETH for gas and test USDC; the spending limit; where the credentials live). After that it needs an assignment that enables the funded mode. `AVAILABLE_PAYMENT_MODES` is unchanged (`["simulated"]`), and no simulated or stubbed-RPC result stands in for it. Deferred, not closed, under ADR-070; owner: Zoey. |
| 3 | Sanitize traces through the shared allowlisted export schema | **Delivered.** `GET /api/runs/:id/export` (operator; every refusal is the unknown-run 404), `fulfill402.trace.v1` with `validateTrace`, `pnpm trace:validate`, `pnpm trace:export`. Five scenario traces validated with exit 0. Seeded-secret, auth-indistinguishability, version, size, run-id, sequence and allowlist tests pass |
| 4 | Build the static replay from those trace files | **Delivered in M6b at `a1415a2`.** `pnpm replay:build` builds a separate Vite root with a relative base. It revalidates the five `8e2c65f` traces on their exact bytes and copies them unchanged next to a checked manifest; a bad trace fails the build. The page validates each trace again and renders it through `recordedSource` on the shared timeline and inspector. It has play, pause, step and scrub controls, scenario moments and `#<id>` navigation. It labels every view "Recorded run — read only" and every scenario simulated, and keeps failed, invalid, empty and unknown states distinct |
| 5 | Confirm the replay makes no live API, payment or RPC requests | **Delivered in M6b at `a1415a2`.** `pnpm test:replay` exit 0 (3 Chromium tests). The built replay is served alone; the only requests are the page, two assets, the manifest and the five traces, with 0 violations. Two negative controls are blocked and recorded: API, query, foreign-origin and `POST` requests, and a WebSocket from the page fixture. A scan of the production bundle found no `lab-controls` chunk, no live defaults, no database client, no seeded secret and no source map, and all traces valid ([evidence](docs/evidence/m6/README.md#item-5--no-live-api-payment-or-rpc-request)) |
| 6 | Record the 90–120 s walkthrough | **Delivered in M6b at `a1415a2`.** [`walkthrough.webm`](docs/evidence/m6/a1415a2/walkthrough/walkthrough.webm) records 102 566 ms of wall clock (the container reports 111.76 s), SHA-256 `f647e792…b0cd`. Its seven segments are each labelled with scenario, run and SIMULATED. It was recorded from the static replay with no API, database, worker or RPC running ([index](docs/evidence/m6/README.md#item-6--the-walkthrough)) |
| 7 | Record the real environment, versions, durations and limitations | **Delivered for M6a and M6b** (the M6b command matrix is in the evidence index). For M6a: Host, toolchain, database and browser, every command with its exit code, the skips with their reasons, and one-host durations are in the evidence index. HANDOFF.md and START_HERE.md now match git. README.md and the M3/M4 status headers are corrected on the M7 task branch (not yet merged). |

## M6b — items 4, 5 and 6 at `a1415a2`

- Commits: `3ca3682` adds the `trace:export` subprocess test. `9fe0e58` adds the replay, its static-only proof, the bundle scan and the walkthrough recorder. `a1415a2` is the round-1 fix. A documentation and evidence commit follows.
- Checks at `a1415a2` (Node 24.22.0, pnpm 12.14.0, disposable PostgreSQL 17.11), each with its exit code:

  | Check | Exit | Result |
  | --- | --- | --- |
  | `typecheck` | 0 | |
  | `build` | 0 | |
  | `pnpm test` | 0 | 290 passed, 7 platform-skipped |
  | `pnpm test:integration` | 0 | 121 passed, including `trace-export-cli.test.ts` (4) on PostgreSQL |
  | `pnpm test:e2e` | 0 | 4 passed; the M5 summary still goes to its default path |
  | `pnpm test:replay` | 0 | 3 passed |
  | Recorded replay run (static-only and walkthrough) | 0 | 4 passed |
  | `replay-bundle` scan | 0 | |
  | `trace:validate` | 0 ×5 | |

  Exact commands: [the evidence index](docs/evidence/m6/README.md#commands-and-results-at-a1415a2).
- **Not run:** `lab:scenarios` (no scenario, API or worker code changed), Compose/`lab:up`, `trace:export` against a live lab, a GitHub Pages publication (the subpath is proved only under a local `/fulfill402/` base), Firefox/WebKit, Linux, assistive technology and funded Base Sepolia (item 2, blocked).
- No ADR was added: the replay follows docs/09, ADR-057 (one renderer behind `TimelineSource`) and ADR-059 (the lab controls live only in the live dashboard's lazy chunk).

### M6b review round 1 (Codex, `REQUEST_CHANGES`)

| Finding | Status |
| --- | --- |
| [blocking] The request guard watched only pages created after it was installed, so a WebSocket from the page fixture escaped the static-only proof | **Fixed in `a1415a2`.** Every WebSocket of the context is routed without a server connection and recorded, and existing and later pages are observed. A new Chromium regression opens one from the fixture page and requires a violation and zero server upgrades; it was red before the fix |
| [blocking] M6_STATUS, the evidence index and HANDOFF still described the pre-M6b state, and the recording existed only outside the repository | **Fixed in the documentation commit.** This section, the [M6b evidence section](docs/evidence/m6/README.md#m6b--static-replay-static-only-proof-and-walkthrough-code-revision-a1415a2) and HANDOFF were added. The recording was re-made at `a1415a2` and committed under `docs/evidence/m6/a1415a2/walkthrough/`, with its hash, measured durations and segment labels |
| [non-blocking] `walkthrough.json` measures from page creation, while the media is 111.76 s | **Fixed on `fix/m6b-followups`.** v2 records media duration from the saved video via `ffprobe`, enforces 90–120 s, and separately labels wall clock and segment offsets. A temporary one-second trim is rejected; both media regressions were proved red first |
| [non-blocking] A failed or pending load shows "Showing 0 of 0 events" beside `unknown` totals | **Fixed on `fix/m6b-followups`.** Loading, unavailable and invalid player labels use their state text, including the accessible scrubber label. A validated empty trace retains a genuine zero. Four state cases cover this; the three unknown-total cases were proved red first |
| [non-blocking] `trace-export-cli.test.ts` teardown throws a second error when setup fails, for example when `F402_TEST_ADMIN_URL` is unset | **Fixed on `fix/m6b-followups`.** Only created resources are released, with later cleanup attempted in `finally`. A subprocess regression deliberately fails setup and sees only the original error for all four cases; it was red with the old teardown |

### M6b follow-up verification — 11 November 2026

On `fix/m6b-followups`, based on `2297f21`, all three non-blocking findings above are fixed. `pnpm typecheck` exits 0 (11 projects); `pnpm test` exits 0 (295 passed, 7 existing platform skips, 28 files); replay build and static-only exit 0 (3 passed); walkthrough exits 0 (3 passed; saved media 111,760 ms, wall clock 102,494 ms); `pnpm test:integration` exits 0 (121 passed, 20 files, disposable PostgreSQL 17.11). Exact commands, red/green proof, the measurement labels and limits are in [the follow-up evidence](docs/evidence/m6/followups.md). No new large video asset is committed. The funded M6 item remains blocked.

### M6b limits

- The walkthrough is 13.2 MB of VP9 committed under its own directory, so it can be excluded at integration if it should be hosted elsewhere. Its captions are an overlay added by the recorder, not part of the replay.
- The replay bundle carries the contracts validator (one 336 kB minified script, 103 kB gzip), so the browser revalidates traces with the same code as `trace:validate`.

## Checks at `8e2c65f` (Node 24.22.0, pnpm 12.14.0, disposable PostgreSQL 17)

typecheck 0; build 0; `pnpm test` 0 (267 passed, 7 platform-skipped); `pnpm test:integration` 0 (116); `pnpm test:e2e` 0 (4, Chromium); `pnpm lab:scenarios` 0 (4); `trace:validate` 0 on all five traces and 1 for a foreign run id; `trace:export` 2 (usage) and 1 (no lab state). **Not run:** `trace:export` against a live lab (it needs Compose `lab:up`, never run here), Compose, Firefox/WebKit, Linux, assistive technology, and funded Base Sepolia.

## Review round 1 (Codex, `REQUEST_CHANGES`, two blocking findings — both fixed)

| # | Finding | Resolution at the fix commit |
| --- | --- | --- |
| [P1] | `packages/contracts/src/trace.ts` validated `entityId`/`correlationId` by charset only, so a credential-shaped token (e.g. `ghp_…`) passed validation and the export returned 200 with it | References now use closed shapes per entity type (`isEntityReference`), tokens are rejected in both fields, and the shapes the writer emits still pass — ADR-068, four new assertions in `packages/contracts/test/unit/trace.test.ts` proved red-green |
| [P2] | This file claimed `HANDOFF.md`, `START_HERE.md` and `M5_STATUS.md` had been updated; none had changed | `HANDOFF.md` now carries the M6a state, checks, the item-2 blocker and the next gate; `START_HERE.md` and `M5_STATUS.md` no longer describe an earlier milestone as current |

After the fix: `@fulfill402/contracts` 47 tests (was 46), `pnpm test` 0 (268 passed, 7 platform-skipped), `pnpm test:integration` 0 (117, real PostgreSQL 17), and `trace:validate` 0 on the five evidence traces, all re-run at the fix commit; the counts above stay tied to `8e2c65f`, where the scenario evidence was produced.

## Post-merge review (council, ADR-069) — one follow-up commit

A pre-merge council of the two reviewers reproduced two gaps in the export boundary; both are fixed in
`e68535b` on `fix/trace-boundary`, after the M6a merge `5596036`:

| Finding | Fix |
| --- | --- |
| A string under an allowlisted key was checked only by charset, so `https:rpc.internal.invalid:8545`, `C:secrets.json`, `lab-password-2026` and `10.0.0.5:8545` passed with `omittedFields: 0` | Per-key vocabularies and shapes in `isProjectableField`, shared by the projection and the validator; writers' reasons typed as `EventReason` (ADR-069) |
| Duplicate JSON keys let a file carry a value `JSON.parse` drops, so a token in a duplicated `entityId` validated | `validateTrace` refuses text that is not exactly `serializeTrace(parsed)` (`not_canonical`) |

At `e68535b`: `@fulfill402/contracts` 52 tests (was 47) with both guards proved red-green by removing
them; `pnpm typecheck` 0 across all workspaces; `pnpm test` 273 passed, 7 platform-skipped;
`export.test.ts` 3 passed against PostgreSQL 17; all five committed traces still valid. The six
process-spawning integration tests (reconciliation, restart, scenarios) fail in a fresh worktree on
this host **with and without this change** — proved by stashing it — because they need an initialized
lab directory that a fresh worktree does not have; they are not a regression and their M6a results
remain the implementer's recorded run at `8e2c65f`.

## Limits and risks a reviewer should know

- The plain-token rule tightens the M5 dashboard too. A path, URL, header value or sentence under an allowlisted key is now withheld from the live inspector as well as from the export (ADR-066). No current event writes such a value, and all M5 e2e tests pass.
- The export route answers 404 to refused callers, where every other operator route answers 401. That is deliberate, so that a refusal does not reveal whether the run exists.
- `treeClean` ignores untracked files, because the run writes untracked evidence. `pnpm test:e2e` rewrites the tracked M5 screenshots, so run it before `lab:scenarios` and restore `docs/evidence/m5` first (the evidence index records this).
- The export reads a whole run into memory before the 5 MiB check. That is acceptable for a one-run lab, but it is not a streaming export.
- The recovery durations are one-host observations under a documented bound. They are not performance claims.
