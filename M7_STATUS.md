# M7 GitHub launch status (Wave 1 on a task branch; not merged, not released)

This is Wave 1 of M7, on task branch `agent/fulfill402-m7-1055`, based on `2297f2142c41c94aadf3277982189934c7157d5b` (`main` after PR #11). The M6b evidence commit `287bdee` is an ancestor of this branch (command 3 below). Nothing here is merged, tagged or published: the checks below ran on this branch at `2297f21`, and the owner still has to integrate, merge, tag `v0.1.0` and publish. v0.1.0 is simulation-only: every payment in this repository comes from the simulated adapter, no funded Base Sepolia purchase has been made, and no verified-testnet, mainnet, audited or broad-compatibility claim is made (ADR-070).

## Items

| # | Item | Outcome |
| --- | --- | --- |
| 1 | README | **Delivered in Wave 1.** `README.md` replaced with the launch content and the `docs/09_UI_AND_DEMO.md` note |
| 2 | CI | **Pending lead finish:** `.github/workflows/ci.yml` and `docs/CI_AND_RELEASE.md` |
| 3 | Notices, security and changelog | **Delivered.** `THIRD_PARTY_NOTICES.md`, `SECURITY.md` and `CHANGELOG.md` are in place. `.github/CODEOWNERS` is unchanged and still reads `* @zoeydevops` |
| 4 | Audit | **Delivered in Wave 1.** `docs/evidence/m7/authorship-and-tree-audit.md` |
| 5 | Launch documents | **Delivered in part.** This file and `docs/11_GITHUB_LAUNCH_CHECKLIST.md`; `HANDOFF.md` and `START_HERE.md` are pending lead finish |
| 6 | Scope record | **Delivered in Wave 1.** `docs/M7_DECISIONS.md`, ADR-070 |

## Command matrix

Run in Git Bash from the worktree root with `C:/Users/Zoey/Hermes/tools/fulfill402-gate` first on `PATH`. Each command's output is saved under the ignored `.local/m7/`. A revision of `2297f21` is the worktree HEAD; every row ran against it.

| # | Command | Exit | Counts / result | Revision |
| --- | --- | --- | --- | --- |
| 1 | `node --version` | 0 | `v24.22.0` — the pinned gate toolchain first on `PATH` | `2297f21` |
| 2 | `pnpm --version` | 0 | `12.14.0` | `2297f21` |
| 3 | `git merge-base --is-ancestor 287bdee HEAD` | 0 | exit 0: `287bdee` is an ancestor of `2297f21` | `2297f21` |
| 4 | `pnpm install --offline --frozen-lockfile --ignore-scripts` | 0 | lockfile up to date and unchanged; all 12 workspace projects; 190 packages hard-linked from the local store, downloaded 0, no lifecycle scripts | `2297f21` |
| 5 | `pnpm typecheck` | 0 | 11 of 12 workspace projects typechecked (the 12th has no typecheck script) | `2297f21` |
| 6 | `pnpm test` | 0 | **290 passed, 7 skipped, 0 failed** — summed from the 9 per-workspace vitest summary lines (27 test files): contracts 52 passed, `scripts/lab` 26 passed + 3 skipped, report 47, runtime 5, db 6, web 31, payments 61, api 7, buyer 55 passed + 4 skipped. The 7 skips are the platform gates (3 Docker CLI/image-stage rehearsals, 4 POSIX file modes/symlinks/SIGTERM on Windows); a skip is not a pass | `2297f21` |
| 7 | `pnpm build` | 0 | typecheck plus the Vite build; `lab-controls` stays a separate 0.77 kB lazy chunk | `2297f21` |
| 8 | `pnpm --filter @fulfill402/api exec vitest run test/unit/app.test.ts` | 0 | 7 passed (1 file) | `2297f21` |
| 9 | `pnpm replay:build` | 0 | 127 modules transformed; the 5 `8e2c65f` traces revalidated and copied unchanged next to the manifest | `2297f21` |
| 10 | `pnpm trace:validate -- docs/evidence/m6/8e2c65f/trace-F1.json` | 0 | `valid fulfill402.trace.v1`, 16 events, seq 1..16 | `2297f21` |
| 11 | `pnpm trace:validate -- docs/evidence/m6/8e2c65f/trace-F2.json` | 0 | `valid fulfill402.trace.v1`, 14 events, seq 1..14 | `2297f21` |
| 12 | `pnpm trace:validate -- docs/evidence/m6/8e2c65f/trace-F3.json` | 0 | `valid fulfill402.trace.v1`, 14 events, seq 1..14 | `2297f21` |
| 13 | `pnpm trace:validate -- docs/evidence/m6/8e2c65f/trace-F4-full-restart.json` | 0 | `valid fulfill402.trace.v1`, 19 events, seq 1..19 | `2297f21` |
| 14 | `pnpm trace:validate -- docs/evidence/m6/8e2c65f/trace-F4-restart-worker.json` | 0 | `valid fulfill402.trace.v1`, 21 events, seq 1..21 | `2297f21` |
| 15 | `pnpm test:replay` | 0 | 3 passed (pre-installed Chromium; no browser was downloaded): static assets only, honest failed/invalid/empty states, and a blocked WebSocket | `2297f21` |
| 16 | `pnpm test:integration` | not run | `F402_TEST_ADMIN_URL` is not set in this environment, and no container is started to create one. Owner: Zoey | not run |

## Not run

- **funded Base Sepolia** — blocked, not attempted. It needs the owner's explicit authorization to fund and use a testnet wallet and to choose a facilitator and RPC endpoint; `AVAILABLE_PAYMENT_MODES` stays `["simulated"]` and no simulated or stubbed-RPC result stands in for it (ADR-070). Owner: Zoey.
- **GitHub Pages publication** — nothing is published; the subpath is proved only under a local `/fulfill402/` base. Owner: Zoey.
- **Firefox and WebKit** — no owner authorization to fetch those browsers, and browsers are never downloaded here; Chromium only. Owner: Zoey.
- **Linux** — no Linux host in this environment; Windows 11 only. Owner: Zoey.
- **assistive technology** — no screen-reader or keyboard-only pass was performed. Owner: Zoey.
- **Compose `lab:up`** — not run here, and not run since M4; the scenarios run as host processes. Owner: Zoey.
- **A fresh clone on a clean machine** — not run; this worktree already had a warm pnpm store and no clone was taken. Owner: the lead re-run and Zoey.
- **The PR workflow on GitHub-hosted runners** — it has never run; no workflow is committed yet, so nothing can be said about it. Owner: the lead finish, Zoey.
- **`pnpm test:e2e`** — not run, because it rewrites the tracked M5 screenshots and `docs/evidence/m5/playwright-summary.json`; that would dirty the tree this matrix is recorded on. Owner: Zoey.
- **`pnpm lab:scenarios`** — not run: no scenario, API or worker code changed in M7, and the recorded run stays the one at `8e2c65f`. Owner: the lead re-run at the integrated candidate.
- **`trace:export` against a live lab** — not run; it needs `lab:init` plus `lab:up` (Compose), which is out of scope here. Owner: Zoey.
- **Command 16, `pnpm test:integration`** — skipped because `F402_TEST_ADMIN_URL` was unset and no database container is started (see the matrix). Owner: Zoey.

## Owner actions (not done here)

- Delete the stale task branches `task/m1-foundation`, `task/m2-purchase`, `task/m3-durable-execution` and `claude/dreamy-fermat-fedv65` (12 assistant-authored commits, none of them in `main`; their PR pages stay visible after the branches are deleted).
- Set the repository metadata and governance: labels, milestone issues, topics, the About text and the website URL (after publication), private vulnerability reporting, alerts, and branch rules.
- Mark the PRs ready, merge, tag `v0.1.0`, publish the release and the replay, then test as a signed-out visitor.

## Pending lead finish

- The CI workflow and its pinned action SHAs, with `docs/CI_AND_RELEASE.md` brought into line with it.
- `HANDOFF.md` and `START_HERE.md`.
- A re-run of this matrix at the integrated candidate (fresh clone, integration suite with a disposable PostgreSQL, and the workflow on GitHub-hosted runners).
