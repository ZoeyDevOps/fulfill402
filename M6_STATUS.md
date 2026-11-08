# M6 real evidence and static replay status (slice M6a delivered; M6 not complete)

M6a (items 1, 3 and 7) is implemented on task branch `agent/fulfill402-m6a-0417`, on top of the M5 merge `3943986` (PR #7). The tested code revision is `8e2c65f`; the commit after it adds only documentation and evidence. It awaits Codex review and owner integration. Nothing here implies acceptance, merge or release. Items 2, 4, 5 and 6 are open, and item 2 is blocked.

- Decisions: [ADR-066 and ADR-067](docs/M6_DECISIONS.md).
- Evidence index: [docs/evidence/m6/README.md](docs/evidence/m6/README.md). Files: [docs/evidence/m6/8e2c65f/](docs/evidence/m6/8e2c65f/).

## Items

| # | Playbook item | Outcome |
| --- | --- | --- |
| 1 | Run and record F1–F4 in simulated mode | **Recorded at `8e2c65f`.** `pnpm lab:scenarios` exit 0 (4 tests). Five summaries carry `revision`, `treeClean: true` and every check passed (F1 11/11, F2 9/9, F3 8/8, F4 restart-worker 7/7, F4 full restart with retained state 8/8). This is simulated-payment evidence on real processes and PostgreSQL 17, not chain evidence |
| 2 | Funded Base Sepolia verification and settlement-to-DB recovery | **Blocked — not attempted.** It needs the owner's explicit authorization to fund and use a Base Sepolia buyer wallet and to select a facilitator and RPC endpoint (testnet ETH for gas and test USDC; the spending limit; where the credentials live). After that it needs an assignment that enables the funded mode. `AVAILABLE_PAYMENT_MODES` is unchanged (`["simulated"]`), and no simulated or stubbed-RPC result stands in for it |
| 3 | Sanitize traces through the shared allowlisted export schema | **Delivered.** `GET /api/runs/:id/export` (operator; every refusal is the unknown-run 404), `fulfill402.trace.v1` with `validateTrace`, `pnpm trace:validate`, `pnpm trace:export`. Five scenario traces validated with exit 0. Seeded-secret, auth-indistinguishability, version, size, run-id, sequence and allowlist tests pass |
| 4 | Build the static replay from those trace files | **Open (not in this slice).** The traces it would read are in the evidence directory; the replay build does not exist |
| 5 | Confirm the replay makes no live API, payment or RPC requests | **Open (not in this slice)** |
| 6 | Record the 90–120 s walkthrough | **Open (not in this slice)** |
| 7 | Record the real environment, versions, durations and limitations | **Delivered for M6a.** Host, toolchain, database and browser, every command with its exit code, the skips with their reasons, and one-host durations are in the evidence index. The startup notes (HANDOFF, START_HERE, M5_STATUS) now match git |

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
