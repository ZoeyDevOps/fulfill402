# M7 GitHub launch status (on a task branch; not merged, not released)

This is Wave 1 of M7, on task branch `agent/fulfill402-m7-1055`, based on `2297f2142c41c94aadf3277982189934c7157d5b` (`main` after PR #11). The M6b evidence commit `287bdee` is an ancestor of this branch (command 3 below). Nothing here is merged, tagged or published: the checks below ran at `4913c11`, the integrated Wave 1 candidate. Its code is identical to `2297f21`; every Wave 1 commit changes documentation only. The owner still has to integrate, merge, tag `v0.1.0` and publish. v0.1.0 is simulation-only: every payment in this repository comes from the simulated adapter, no funded Base Sepolia purchase has been made, and no verified-testnet, mainnet, audited or broad-compatibility claim is made (ADR-070).

## Items

| # | Item | Outcome |
| --- | --- | --- |
| 1 | README | **Partially verified at `cef5b5e`; broad in-order gate remains open.** A genuinely new clone completed install and the Compose run/purchase/shutdown sequence. The first integration run failed without host dashboard assets (110 passed, 6 failed, 5 setup-skipped); e2e built them and passed 4/4, then integration passed 121/121. The earlier no-services README block was not run in full. Make the host build prerequisite explicit for standalone integration and verify the complete README order. [Fresh-clone evidence](docs/evidence/m7/fresh-clone-cef5b5e.md) |
| 2 | CI | **Delivered; never run on GitHub.** `.github/workflows/ci.yml` runs on `pull_request` and on pushes to `main` with `contents: read`, two SHA-pinned actions and a PostgreSQL 17.11 service. It runs install, typecheck, unit tests, build, integration (F1–F4 included), trace validation, the static replay proof, the dashboard end-to-end suite and `scripts/ci/secret-scan.sh`. [docs/CI_AND_RELEASE.md](docs/CI_AND_RELEASE.md) records the pins and how they were verified. Local validation is in rows 17–21. The first GitHub run happens when the owner opens the PR |
| 3 | Notices, security and changelog | **Delivered.** `THIRD_PARTY_NOTICES.md`, `SECURITY.md` and `CHANGELOG.md` are in place. `.github/CODEOWNERS` is unchanged and still reads `* @zoeydevops` |
| 4 | Audit | **Delivered in Wave 1.** `docs/evidence/m7/authorship-and-tree-audit.md` |
| 5 | Launch documents | **Delivered.** This file, `docs/11_GITHUB_LAUNCH_CHECKLIST.md`, `HANDOFF.md` and `START_HERE.md` |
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
| 16 | `pnpm test:integration` | not run | `F402_TEST_ADMIN_URL` is not set in this environment, and no container is started to create one. The CI workflow runs it against its own PostgreSQL service. Owner: Zoey (first CI run) | not run |

Rows 17–21 cover the CI workflow and the audit re-run. They ran on the round-2 candidate: `2c0ba68` plus the staged changes of the commit that adds this text. That commit adds the workflow, the scan script and documents, and changes no code under `apps/` or `packages/`. Outputs are under the ignored `.local/m7-lead/ci-local/`.

| # | Command | Exit | Counts / result | Revision |
| --- | --- | --- | --- | --- |
| 17 | The workflow's runnable steps in order: toolchain check, `pnpm install --frozen-lockfile --ignore-scripts --offline`, `pnpm typecheck`, `pnpm test`, `pnpm build`, the five-trace `trace:validate` loop, `secret-scan.sh tracked`, `pnpm test:replay`, `secret-scan.sh bundle apps/web/build/replay` | 0 ×9 | Same results as rows 4–15: 290 passed and 7 skipped across 9 summaries, 5 traces valid, 3 replay tests passed. Both scans clean. `--offline` was added because this host installs from its store | candidate |
| 18 | `node .local/m7-lead/wfcheck.cjs` (structural check of `ci.yml`) | 0 | No tabs and 2-space indents; only `actions/checkout` and `actions/setup-node`, each pinned to a 40-hex SHA; `contents: read` and no write grant; no `pull_request_target`, `workflow_run` or `secrets.`; no commit, push or upload; every `pnpm` script exists; the PostgreSQL digest equals `compose.yaml`. **No YAML parser or actionlint was available, so the file was not parsed** | candidate |
| 19 | `secret-scan.sh bundle` on a copy of the replay with a generated fake buyer token and a `.map` file added | 1 | Reports `index.html:16` and the source map. The negative control fails as intended | candidate |
| 20 | `secret-scan.sh tracked` with a staged scratch file holding a fake `AKIA` id (unstaged afterwards) | 1 | Reports the scratch file's path:line. The negative control fails as intended | candidate |
| 21 | Audit B2, B5 and C6 against the staged candidate (`git grep --cached`), and C7–C10 on the rebuilt replay | see audit | [docs/evidence/m7/authorship-and-tree-audit.md](docs/evidence/m7/authorship-and-tree-audit.md) records every command with its literal pattern and exit | candidate |

## Fresh-clone verification at `cef5b5e` — 11 November 2026

Rows 22–36 ran from a genuinely new clone of `cef5b5ed35ca5d491620d150fdb462b0ffe97371`, on `verify/m7-fresh-clone`. Source HEAD remained at that exact revision throughout testing; only the three permitted evidence/status/checklist files are changed by the subsequent evidence commit. The package store and Docker build cache were warm; the checkout was empty before cloning. [Full commands, timings, first error, containers, cleanup and not-run list](docs/evidence/m7/fresh-clone-cef5b5e.md).

| # | Command | Exit | Counts / result | Revision |
| --- | --- | --- | --- | --- |
| 22 | `git clone --branch agent/fulfill402-m7-1055 --single-branch https://github.com/ZoeyDevOps/fulfill402.git <new-empty-directory>` | 0 | New absent destination; no checkout, node_modules or root .env reused | `cef5b5e` |
| 23 | `git rev-parse HEAD`; `git status --porcelain` | 0 / 0 | Exact full assigned SHA; clean tree before tests and diagnostic retry | `cef5b5e` |
| 24 | `pnpm install --frozen-lockfile` | 0 | 12 workspaces; 190 packages reused / added, 0 downloaded; no offline or ignore-scripts flag | `cef5b5e` |
| 25 | `pnpm lab:init` | 0 | Five credential files and compose.env newly created; no values printed | `cef5b5e` |
| 26 | `pnpm lab:doctor` | 0 | All 9 checks passed; no lab volumes before startup | `cef5b5e` |
| 27 | `pnpm lab:up --headless` | 0 | 28.053 s including build to healthy/host ready; 4 service containers | `cef5b5e` |
| 28 | `pnpm lab:run` | 0 | Active simulated run created | `cef5b5e` |
| 29 | `pnpm lab:buyer purchase --run 434114f5-c805-46db-870e-7d95a80728ab` | 0 | Admitted, SETTLED, QUEUED; one automatically removed buyer-cli container; no daemon | `cef5b5e` |
| 30 | `pnpm lab:down` | 0 | 4 services and lab network removed; retained volumes cleaned up separately | `cef5b5e` |
| 31 | README Git Bash disposable-PostgreSQL recipe | 0 | `fulfill402-test-pg`, PostgreSQL 17.11 on loopback port 55432; exact commands in evidence | `cef5b5e` |
| 32 | README PowerShell `F402_TEST_ADMIN_URL` assignment | 0 | Evaluated before suites without printing the credential; successful database connections | `cef5b5e` |
| 33 | `pnpm test:integration` (first attempt) | **1** | **110 passed, 6 failed, 5 setup-skipped; 16 passed / 4 failed files.** `Error: build the dashboard first: pnpm build` | `cef5b5e` |
| 34 | `pnpm test:e2e` | 0 | Host dashboard build, then 4 Chromium tests passed, 0 skipped | `cef5b5e` |
| 35 | `pnpm test:integration` (diagnostic retry after e2e build) | 0 | 121 passed, 0 skipped, 20 files; earlier failure retained as a distinct result | `cef5b5e` |
| 36 | Conditional `pnpm test:replay` | not run | No `test:replay` command is listed in this revision's README; assignment condition not met | `cef5b5e` |

The first-pass integration failure exposes a host-build precondition in the assignment's shortened sequence. The README already lists `pnpm build` in its earlier no-services block; this run did not execute that entire block and does not prove it fails. The M7 implementer owns an explicit standalone-integration prerequisite and complete in-order verification; Zoey accepts the gate. Compose run creation/purchase succeeded; no ADR-052 change is needed for those observed commands.

## Not run in the original Wave 1 verification

The historical list below describes the earlier run only. Rows 22–36 and the fresh-clone evidence supersede its Compose, clone, integration and e2e omissions for this host; the fresh-clone evidence's not-run list is current for this follow-up.

- **funded Base Sepolia** — blocked, not attempted. It needs the owner's explicit authorization to fund and use a testnet wallet and to choose a facilitator and RPC endpoint; `AVAILABLE_PAYMENT_MODES` stays `["simulated"]` and no simulated or stubbed-RPC result stands in for it (ADR-070). Owner: Zoey.
- **GitHub Pages publication** — nothing is published; the subpath is proved only under a local `/fulfill402/` base. Owner: Zoey.
- **Firefox and WebKit** — no owner authorization to fetch those browsers, and browsers are never downloaded here; Chromium only. Owner: Zoey.
- **Linux** — no Linux host in this environment; Windows 11 only. The CI workflow's first run on `ubuntu-24.04` would also be the first Linux run of the tests that skip on Windows. Owner: Zoey.
- **assistive technology** — no screen-reader or keyboard-only pass was performed. Owner: Zoey.
- **Compose `lab:up`** — not run here, and not run since M4; the scenarios run as host processes. The README's Compose sequence (`lab:up --headless`, `lab:run`, `lab:buyer purchase`) is therefore unverified at this revision. Owner: Zoey.
- **A fresh clone on a clean machine** — not run; this worktree already had a warm pnpm store and no clone was taken. Owner: assistant (a clean-machine run), then Zoey.
- **The PR workflow on GitHub-hosted runners** — it has never run. The workflow is committed on this unmerged branch, and only the owner pushes it or opens the PR. Owner: Zoey.
- **`pnpm test:e2e`** — not run here: it needs PostgreSQL, and it rewrites the tracked M5 screenshots and `docs/evidence/m5/playwright-summary.json`. The CI workflow runs it in a throwaway checkout. Owner: Zoey (first CI run).
- **`pnpm lab:scenarios`** — not run: no scenario, API or worker code changed in M7, `F402_TEST_ADMIN_URL` is unset and no container is started; the recorded run stays the one at `8e2c65f`. Owner: Zoey.
- **`trace:export` against a live lab** — not run; it needs `lab:init` plus `lab:up` (Compose), which is out of scope here. Owner: Zoey.
- **Command 16, `pnpm test:integration`** — skipped because `F402_TEST_ADMIN_URL` was unset and no database container is started (see the matrix). Owner: Zoey.

## Owner actions (not done here)

- Delete the stale task branches `task/m1-foundation`, `task/m2-purchase`, `task/m3-durable-execution` and `claude/dreamy-fermat-fedv65` (12 assistant-authored commits, none of them in `main`; their PR pages stay visible after the branches are deleted).
- Set the repository metadata and governance: labels, milestone issues, topics, the About text and the website URL (after publication), private vulnerability reporting, alerts, and branch rules.
- Mark the PRs ready, merge, tag `v0.1.0`, publish the release and the replay, then test as a signed-out visitor.

## Open (owner: assistant)

- A format and lint script: none exists, so CI runs neither.
- A cold-machine run and the first CI run remain open. The full in-order README verification is closed: `docs/evidence/m7/readme-sequence-9620c63.md` records every documented command, in order, from an empty checkout at `9620c63`, each exiting 0. The host-build prerequisite for standalone integration is no longer open: `README.md` names `pnpm build` in the integration block and the failure is recorded in the evidence document.

## Lead review of Wave 1

The lead's integration pass corrected the following:
- The audit's A6–A8 first ran in an isolated clone with no remote, so it missed the four assistant-authored branches. They were re-run in the shared repository: 12 commits, none of them in `main`.
- The README's container recipe passed absolute container paths that Git Bash rewrites. It is replaced with an `--env-file` form and labelled as not executed.
- SECURITY.md claimed every request is Host-checked. `GET /api/health` and the built dashboard files are not, and the page now lists both.
- In the launch checklist, the GitHub Pages line was ticked without publication and the README line was left open after the README met it. The bootstrap lines cited the wrong evidence. All three are corrected.
- The dependency inventory was first generated under Node 24.19.0. It was re-run under the pinned 24.22.0 with identical counts.

Round 2, after the adversary's review:
- Added the CI workflow, `scripts/ci/secret-scan.sh` and the matching `docs/CI_AND_RELEASE.md` section (item 2).
- Updated `HANDOFF.md` and `START_HERE.md` (item 5). START_HERE no longer says the evidence includes a real testnet integration.
- The audit's B2, B3, C6 and C8 rows had shown placeholders instead of their patterns. They now record the literal commands, and B2, B5 and C6–C10 were re-run against this candidate.
- The README's Compose block now starts the lab with `--headless`, so the buyer CLI can purchase. The checklist line 'Replace planning README only after the described commands genuinely work' is open again until that sequence and the container recipe are executed.
