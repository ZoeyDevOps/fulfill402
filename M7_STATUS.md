# M7 GitHub launch status (Wave 1 on a task branch; not merged, not released)

This is Wave 1 of M7, on task branch `agent/fulfill402-m7-1055`, based on `2297f2142c41c94aadf3277982189934c7157d5b` (`main` after PR #11). The M6b evidence commit `287bdee` is an ancestor of this branch (command 3 below). Nothing here is merged, tagged or published: the checks below ran at `4913c11`, the integrated Wave 1 candidate. Its code is identical to `2297f21`; every Wave 1 commit changes documentation only. The owner still has to integrate, merge, tag `v0.1.0` and publish. v0.1.0 is simulation-only: every payment in this repository comes from the simulated adapter, no funded Base Sepolia purchase has been made, and no verified-testnet, mainnet, audited or broad-compatibility claim is made (ADR-070).

## Items

| # | Item | Outcome |
| --- | --- | --- |
| 1 | README | **Delivered in Wave 1.** `README.md` replaced with the launch content and the `docs/09_UI_AND_DEMO.md` note |
| 2 | CI | **Open.** No workflow exists. `.github/workflows/ci.yml` and `docs/CI_AND_RELEASE.md` were outside this wave's files. They need their own assignment, with each action SHA verified upstream. Owner: assistant |
| 3 | Notices, security and changelog | **Delivered.** `THIRD_PARTY_NOTICES.md`, `SECURITY.md` and `CHANGELOG.md` are in place. `.github/CODEOWNERS` is unchanged and still reads `* @zoeydevops` |
| 4 | Audit | **Delivered in Wave 1.** `docs/evidence/m7/authorship-and-tree-audit.md` |
| 5 | Launch documents | **Delivered in part.** This file and `docs/11_GITHUB_LAUNCH_CHECKLIST.md`; `HANDOFF.md` and `START_HERE.md` were outside this wave's files, are not updated, and still describe the state before M7. Owner: assistant |
| 6 | Scope record | **Delivered in Wave 1.** `docs/M7_DECISIONS.md`, ADR-070 |

## Command matrix

Run in Git Bash from the worktree root with `C:/Users/Zoey/Hermes/tools/fulfill402-gate` first on `PATH`. The lead re-ran rows 1–15 at the integrated candidate `4913c11` in the shared repository and saved each output under the ignored `.local/m7-lead/`. The builder's first run, at `2297f21` in an isolated clone, gave the same exits and counts.

| # | Command | Exit | Counts / result | Revision |
| --- | --- | --- | --- | --- |
| 1 | `node --version` | 0 | `v24.22.0` — the pinned gate toolchain first on `PATH` | `4913c11` |
| 2 | `pnpm --version` | 0 | `12.14.0` | `4913c11` |
| 3 | `git merge-base --is-ancestor 287bdee HEAD` | 0 | exit 0: `287bdee` is an ancestor of `4913c11` | `4913c11` |
| 4 | `pnpm install --offline --frozen-lockfile --ignore-scripts` | 0 | scope: all 12 workspace projects; lockfile up to date, resolution step skipped; `node_modules` already present; no lifecycle scripts | `4913c11` |
| 5 | `pnpm typecheck` | 0 | 11 of 12 workspace projects typechecked (the 12th has no typecheck script) | `4913c11` |
| 6 | `pnpm test` | 0 | **290 passed, 7 skipped, 0 failed** — summed from the 9 per-workspace vitest summary lines (27 test files): contracts 52 passed, `scripts/lab` 26 passed + 3 skipped, report 47, runtime 5, db 6, web 31, payments 61, api 7, buyer 55 passed + 4 skipped. The 7 skips are the platform gates (3 Docker CLI/image-stage rehearsals, 4 POSIX file modes/symlinks/SIGTERM on Windows); a skip is not a pass | `4913c11` |
| 7 | `pnpm build` | 0 | typecheck plus the Vite build; `lab-controls` stays a separate 0.77 kB lazy chunk | `4913c11` |
| 8 | `pnpm --filter @fulfill402/api exec vitest run test/unit/app.test.ts` | 0 | 7 passed (1 file) | `4913c11` |
| 9 | `pnpm replay:build` | 0 | 127 modules transformed; the 5 `8e2c65f` traces revalidated and copied unchanged next to the manifest | `4913c11` |
| 10 | `pnpm trace:validate -- docs/evidence/m6/8e2c65f/trace-F1.json` | 0 | `valid fulfill402.trace.v1`, 16 events, seq 1..16 | `4913c11` |
| 11 | `pnpm trace:validate -- docs/evidence/m6/8e2c65f/trace-F2.json` | 0 | `valid fulfill402.trace.v1`, 14 events, seq 1..14 | `4913c11` |
| 12 | `pnpm trace:validate -- docs/evidence/m6/8e2c65f/trace-F3.json` | 0 | `valid fulfill402.trace.v1`, 14 events, seq 1..14 | `4913c11` |
| 13 | `pnpm trace:validate -- docs/evidence/m6/8e2c65f/trace-F4-full-restart.json` | 0 | `valid fulfill402.trace.v1`, 19 events, seq 1..19 | `4913c11` |
| 14 | `pnpm trace:validate -- docs/evidence/m6/8e2c65f/trace-F4-restart-worker.json` | 0 | `valid fulfill402.trace.v1`, 21 events, seq 1..21 | `4913c11` |
| 15 | `pnpm test:replay` | 0 | 3 passed (pre-installed Chromium; no browser was downloaded): static assets only, honest failed/invalid/empty states, and a blocked WebSocket | `4913c11` |
| 16 | `pnpm test:integration` | not run | `F402_TEST_ADMIN_URL` is not set in this environment, and no container is started to create one. Owner: Zoey | not run |

## Not run

- **funded Base Sepolia** — blocked, not attempted. It needs the owner's explicit authorization to fund and use a testnet wallet and to choose a facilitator and RPC endpoint; `AVAILABLE_PAYMENT_MODES` stays `["simulated"]` and no simulated or stubbed-RPC result stands in for it (ADR-070). Owner: Zoey.
- **GitHub Pages publication** — nothing is published; the subpath is proved only under a local `/fulfill402/` base. Owner: Zoey.
- **Firefox and WebKit** — no owner authorization to fetch those browsers, and browsers are never downloaded here; Chromium only. Owner: Zoey.
- **Linux** — no Linux host in this environment; Windows 11 only. Owner: Zoey.
- **assistive technology** — no screen-reader or keyboard-only pass was performed. Owner: Zoey.
- **Compose `lab:up`** — not run here, and not run since M4; the scenarios run as host processes. Owner: Zoey.
- **A fresh clone on a clean machine** — not run; this worktree already had a warm pnpm store and no clone was taken. Owner: assistant (a clean-machine run), then Zoey.
- **The PR workflow on GitHub-hosted runners** — it has never run; no workflow is committed yet, so nothing can be said about it. Owner: assistant (the workflow assignment), then Zoey.
- **`pnpm test:e2e`** — not run, because it rewrites the tracked M5 screenshots and `docs/evidence/m5/playwright-summary.json`; that would dirty the tree this matrix is recorded on. Owner: Zoey.
- **`pnpm lab:scenarios`** — not run: no scenario, API or worker code changed in M7, `F402_TEST_ADMIN_URL` is unset and no container is started; the recorded run stays the one at `8e2c65f`. Owner: Zoey.
- **`trace:export` against a live lab** — not run; it needs `lab:init` plus `lab:up` (Compose), which is out of scope here. Owner: Zoey.
- **Command 16, `pnpm test:integration`** — skipped because `F402_TEST_ADMIN_URL` was unset and no database container is started (see the matrix). Owner: Zoey.

## Owner actions (not done here)

- Delete the stale task branches `task/m1-foundation`, `task/m2-purchase`, `task/m3-durable-execution` and `claude/dreamy-fermat-fedv65` (12 assistant-authored commits, none of them in `main`; their PR pages stay visible after the branches are deleted).
- Set the repository metadata and governance: labels, milestone issues, topics, the About text and the website URL (after publication), private vulnerability reporting, alerts, and branch rules.
- Mark the PRs ready, merge, tag `v0.1.0`, publish the release and the replay, then test as a signed-out visitor.

## Open after Wave 1 (owner: assistant, next assignment)

- The CI workflow (`.github/workflows/ci.yml`) with minimum permissions and action SHAs verified upstream, and `docs/CI_AND_RELEASE.md` brought into line with it.
- `HANDOFF.md` and `START_HERE.md`.
- The runs that need services or a clean machine: the integration suite against a disposable PostgreSQL, a fresh clone, and the workflow on GitHub-hosted runners.

## Lead review of Wave 1

The lead's integration pass corrected the following:
- The audit's A6–A8 first ran in an isolated clone with no remote, so it missed the four assistant-authored branches. They were re-run in the shared repository: 12 commits, none of them in `main`.
- The README's container recipe passed absolute container paths that Git Bash rewrites. It is replaced with an `--env-file` form and labelled as not executed.
- SECURITY.md claimed every request is Host-checked. `GET /api/health` and the built dashboard files are not, and the page now lists both.
- In the launch checklist, the GitHub Pages line was ticked without publication and the README line was left open after the README met it. The bootstrap lines cited the wrong evidence. All three are corrected.
- The dependency inventory was first generated under Node 24.19.0. It was re-run under the pinned 24.22.0 with identical counts.
