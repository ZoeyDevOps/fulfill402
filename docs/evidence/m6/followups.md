# M6b follow-ups — 11 November 2026

Branch: `fix/m6b-followups`, based on `main` at `2297f21`. Findings were handled in order: 1, 2, then 3. All changes and tests ran in an isolated worktree. No push, PR, merge, tag, conductor run or M7 work was performed.

## Changes and failing-before/passing-after proof

1. **Unknown replay counts:** the player and accessible scrubber label now use the trace state's own loading, unavailable or invalid label. A validated empty trace still shows `Showing 0 of 0 events` and a total of 0. The evidence index describes these four states separately. Four new rendered-view cases cover both labels and counts. Before the fix, loading, unavailable and invalid failed with `Showing 0 of 0 events`; empty passed. After the fix, all 11 replay-view tests passed.
2. **Trace-export fixture cleanup:** database, pool and server slots are reset before setup, cleanup accesses only created resources, and nested `finally` blocks attempt the later releases even when an earlier release fails. A subprocess regression deliberately removes `F402_TEST_ADMIN_URL` and checks all four integration cases. Before the fix, their original configuration errors were accompanied by `TypeError: Cannot read properties of undefined (reading 'closeAllConnections')`, so the parent regression failed. After the fix, every child case reports exactly one original configuration error and the parent regression passes. The configured integration suite independently passes all four CLI cases on real PostgreSQL.
3. **Walkthrough media duration:** `measureWalkthrough` probes the saved WebM using `ffprobe format.duration`, converts seconds to milliseconds, requires a finite value and enforces the inclusive 90,000–120,000 ms range. The existing duration assertions remain and now receive media duration. New `fulfill402.walkthrough.v2` records label media duration, wall-clock duration and wall-clock segment offsets separately. The historical v1 recording and metadata remain unchanged. Before the fix, the extracted original measurement returned 102,566 ms for a video whose media duration is 111,760 ms and accepted a temporary one-second trim. Both new duration regressions failed. After the fix, both pass; the same guard rejects the trimmed fixture. The fixture is deleted and no new video asset is committed.

## Environment and commands

Windows, Node 24.22.0, pnpm 12.14.0, Playwright 1.64.1 / Chromium. The pinned gate toolchain and the local FFmpeg 9.0.1 `bin` directory were prepended to `PATH`. The walkthrough project now requires `ffprobe` and `ffmpeg` on `PATH`.

Integration used a dedicated disposable `postgres:17` container reporting PostgreSQL 17.11, published only on a loopback port, with tmpfs database storage. Its random password and `F402_TEST_ADMIN_URL` were kept in ignored files and never printed. The container was stopped and both credential files were removed after the tests. The integration harness needed the normal live-web assets, so that build was run before integration. No Compose lab was started.

All commands below ran from the task worktree root. Evidence outputs were redirected under ignored `.local/followups/`: `F402_REPLAY_EVIDENCE_DIR` was set separately for static-only and walkthrough, and `F402_WALKTHROUGH_DIR` was set for the recording. `F402_TEST_ADMIN_URL` was set only for the configured root integration run. These output and connection settings do not skip or relax checks.

| Command | Exit | Counts / result |
| --- | --- | --- |
| `pnpm install --offline --frozen-lockfile --ignore-scripts` | 0 | 190 packages; lockfile unchanged |
| `pnpm --filter @fulfill402/web exec vitest run test/unit/replay-view.test.tsx` before fix | 1 | 3 failed, 8 passed, 11 total |
| `pnpm --filter @fulfill402/web exec vitest run test/unit/replay-view.test.tsx` after fix | 0 | 11 passed |
| `pnpm --filter @fulfill402/api exec vitest run test/unit/trace-export-cli-cleanup.test.ts` before fix | 1 | 1 failed; original setup error plus teardown TypeError |
| `pnpm --filter @fulfill402/api exec vitest run test/unit/trace-export-cli-cleanup.test.ts` after fix | 0 | 1 passed; checks all 4 expected child setup failures |
| `pnpm --filter @fulfill402/web exec playwright test walkthrough-duration.spec.ts --config test/replay/playwright.config.ts --project walkthrough` before fix | 1 | 2 failed |
| `pnpm --filter @fulfill402/web exec playwright test walkthrough-duration.spec.ts --config test/replay/playwright.config.ts --project walkthrough` after fix | 0 | 2 passed |
| `pnpm typecheck` | 0 | 11 workspace projects |
| `pnpm test` | 0 | 295 passed, 7 platform-skipped, 28 files |
| `pnpm --filter @fulfill402/web replay:build` | 0 | 127 modules; 5 recorded traces copied |
| `pnpm --filter @fulfill402/web exec playwright test --config test/replay/playwright.config.ts --project static-only` | 0 | 3 passed |
| `pnpm --filter @fulfill402/web build` | 0 | 128 modules; integration-harness prerequisite |
| `pnpm test:integration` | 0 | 121 passed, 20 files, real PostgreSQL 17.11; CLI 4/4 |
| `pnpm --filter @fulfill402/web exec playwright test --config test/replay/playwright.config.ts --project walkthrough` | 0 | 3 passed: 2 media regressions and the full recording |
| `git diff --check` | 0 | No whitespace errors |

One preliminary duration-test invocation put the positional filename after variadic `--project`: `pnpm --filter @fulfill402/web exec playwright test --config test/replay/playwright.config.ts --project walkthrough walkthrough-duration.spec.ts`. It exited 1 with a project-selection error and ran 0 tests. Moving the filename before the options produced the two-test red and green runs reported above.

The 7 unit-test skips are existing platform gates: 3 Docker rehearsal gates in `scripts/lab`, and 4 Windows-inapplicable POSIX file mode, symlink and graceful SIGTERM cases in `apps/buyer`. They are not passes. No new skip or relaxed validation was introduced.

## Full walkthrough result

- Saved-media duration: **111,760 ms**, measured by `ffprobe` on the saved WebM.
- Wall-clock duration: **102,494 ms**, page creation to context close; segment offsets use that clock and are explicitly not video timestamps.
- 7 labelled segments, simulated payments only, 0 request violations.
- 13,165,613 bytes, 1280×720, SHA-256 `69341629b4fae6c6133fa24bc3c96c4dc3de9627e7eb8050b3f51a5d5672fcba`.
- The new recording, metadata, logs and browser summaries remain under ignored `.local/followups/`; no large asset was added.

## Scope and limits

The source checkout showed only the owner's uncommitted `M3_STATUS.md` and `M4_STATUS.md` edits when checked. Neither file was edited, staged or reverted. Only named task files are staged. M7 evidence, the M7 brief and status, workflows, `PAUSE` and `repos.json` are untouched by this work.

All checks requested by this assignment were run. Funded Base Sepolia, Compose/`lab:up`, a live-lab CLI export, live dashboard e2e, publication, Firefox/WebKit, Linux and assistive technology were not run; none is claimed green. The funded M6 item remains blocked on owner authorization. This task stops at the local branch and report.
