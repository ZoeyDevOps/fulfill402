# Fresh-clone verification at `cef5b5e` — 11 November 2026

Tested revision: **`cef5b5ed35ca5d491620d150fdb462b0ffe97371`**. Verification branch: `verify/m7-fresh-clone`, created at that revision before running the sequence. No application, test, workflow, scanner, README or security-policy change was made. Only this evidence document, `M7_STATUS.md` and the three relevant launch-checklist lines are changed by the evidence commit.

## Verdict and first failure

The **exact numbered verification sequence did not pass end to end on its first attempt**. The README's Compose sequence itself succeeded: install, initialization, doctor, healthy startup, active-run creation, a simulated purchase and shutdown all exited 0. The first failing command was **`pnpm test:integration`, exit 1**: **110 passed, 6 failed, 5 skipped after suite setup failed**, across 20 files (16 passed, 4 failed).

The failure summary's first error was, verbatim:

```text
Error: build the dashboard first: pnpm build
```

The six failed process cases reported, verbatim:

```text
Error: process exited before logging api_ready
```

The host file `apps/web/dist/index.html` was absent before that command. Compose builds the dashboard inside its image; it does not create this host directory. The failed startup-suite hook left its 5 tests skipped; these are not platform skips or passes. The six failed cases were reconciliation (1), F1–F4 scenarios (4), and retained-state restart (1).

The next required command, **`pnpm test:e2e`, exited 0 with 4 passed and 0 skipped**. Its unchanged script runs `vite build` before Playwright and created the host dashboard. The test-generated M5 evidence was copied aside for its summary, then restored to the assigned revision as the README instructs. With the source tree clean and HEAD still at the exact revision above, a separately recorded integration retry exited **0: 121 passed, 0 skipped, 20 files**. This diagnostic retry confirms the missing-build precondition; it does not replace the first failure.

The README already lists `pnpm build` in its earlier no-services block. That entire block was not executed by this numbered assignment, which placed integration immediately after Compose shutdown. Accordingly this result proves the assigned order's missing host-build precondition, **not** a failure of the README's full earlier build block. The broad claim that every README command works in order remains unverified.

## Independent reproduction of the first failure

A second, separate clean checkout of the same revision reproduced both halves of the result:

| Condition                                                       | Command                                                                          | Exit | Result                                                                                                                                                             |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------- | ---: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `cef5b5e`, no `apps/web/dist`                                   | `pnpm test:integration` with `F402_TEST_ADMIN_URL` on a disposable `postgres:17` |    1 | `Error: build the dashboard first: pnpm build`; **root run: 4 of 20 files failed**; inside it the API package ran 66 tests in 10 files with 6 failed and 5 skipped |
| after `pnpm build` (exit 0, `apps/web/dist/index.html` present) | same command                                                                     |    0 | **root run: 121 passed, 0 skipped, 20 files** (API package: 66 passed in 10 files)                                                                                 |

This is why the README's integration section now lists `pnpm build` as a step. Neither run used the warm
worktree of the branch or the verification clone above; each started from its own checkout of `cef5b5e`.

## Host and empty-clone proof

- Windows 11 Pro 10.0.26200, 64-bit; PowerShell commands ran in fresh `-NoProfile` processes.
- Node **24.22.0**, pnpm **12.14.0**, with the pinned gate directory first on `PATH`; Docker Engine **29.9.2**, Docker Compose **5.6.1**. PostgreSQL test server **17.11**; Chromium through Playwright **1.64.1** was already installed.
- The destination `work/m7-fresh-clone-cef5b5e` did not exist before cloning. No worktree or existing checkout was reused. The clone had no `node_modules` or root `.env`; initial `git status --porcelain` was empty. `lab:init` subsequently reported every credential and local configuration file as newly created; doctor reported no lab volumes before startup.
- `git clone --branch agent/fulfill402-m7-1055 --single-branch https://github.com/ZoeyDevOps/fulfill402.git <new-empty-directory>` exited 0. The target is shown relative to the verification workspace above; the parent absolute path is omitted. `git rev-parse HEAD` exited 0 and printed the full assigned revision. `git switch -c verify/m7-fresh-clone` exited 0.
- This was a fresh **checkout on an existing host**, not a cold machine. The normal install used neither `--offline` nor `--ignore-scripts`; it reused 190 packages from the existing store, downloaded 0, and left the lockfile unchanged. The Compose log contains 3 cached build steps. Cold-cache network acquisition was not proved.
- The already-running unrelated `zoey-remote-auth-1` and the pre-existing stopped containers were left alone.

## Commands, exits and timings in execution order

Elapsed seconds include command startup and output capture. Test counts are summed from every workspace summary, not just the last one. Full build/startup output and per-command UTC start/end timestamps are in the separately delivered redacted log archive. Displayed local times are CET (UTC+1).

| Order | Command                                                                          | Exit    | Result                                                                                                                 | Elapsed (s) |
| ----- | -------------------------------------------------------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------- | ----------: |
| 1     | `pnpm install --frozen-lockfile`                                                 | 0       | All 12 workspaces; 190 packages added, 190 reused, 0 downloaded; lockfile unchanged                                    |       6.916 |
| 2     | `pnpm lab:init`                                                                  | 0       | Five credential files plus `compose.env` created under ignored `.local/lab/`; no value printed                         |       0.585 |
| 3     | `pnpm lab:doctor`                                                                | 0       | All 9 checks passed: node, pnpm, profile, lab-files, docker, compose, compose-config, port, volumes                    |       0.886 |
| 4     | `pnpm lab:up --headless`                                                         | 0       | Image built, migration exited 0; PostgreSQL, API and worker healthy; host API ready                                    |      28.053 |
| 5     | `pnpm lab:run`                                                                   | 0       | Created simulated run `434114f5-c805-46db-870e-7d95a80728ab`                                                           |       0.594 |
| 6     | `pnpm lab:buyer purchase --run 434114f5-c805-46db-870e-7d95a80728ab`             | 0       | `admitted`, payment `SETTLED`, execution `QUEUED`, recovered `false`; order `a8e6ad55-c196-4103-be9a-3dee0cdaaa73`     |       1.644 |
| 7     | `pnpm lab:down`                                                                  | 0       | All 4 service containers and the lab network removed; named volumes retained for later cleanup                         |       2.047 |
| 8     | README Git Bash disposable-PostgreSQL recipe (literal commands below)            | 0       | `fulfill402-test-pg`, PostgreSQL 17.11 on `127.0.0.1:55432`; readiness checked                                         |       0.948 |
| 9     | README PowerShell `F402_TEST_ADMIN_URL` assignment, then `pnpm test:integration` | 1       | **110 passed, 6 failed, 5 setup-skipped; 16 passed / 4 failed files**                                                  |      84.546 |
| 10    | Same PowerShell assignment, then `pnpm test:e2e`                                 | 0       | Host Vite build (128 modules) followed by **4 Chromium tests passed, 0 skipped**                                       |      26.607 |
| 11    | Conditional `pnpm test:replay`                                                   | not run | The README at this revision contains no `test:replay` command; the assignment conditioned this step on it being listed |           — |
| 12    | Diagnostic retry: same PowerShell assignment, then `pnpm test:integration`       | 0       | **121 passed, 0 skipped, 20 passed files**, after e2e built the host dashboard; source tree clean at the assigned SHA  |     132.291 |

The recipe was run from the clone in Git Bash, using these README commands unchanged:

```bash
mkdir -p .local
node -e 'const fs = require("node:fs"); const p = require("node:crypto").randomBytes(24).toString("hex"); fs.writeFileSync(".local/pg-admin-password", p); fs.writeFileSync(".local/pg-admin.env", "POSTGRES_PASSWORD=" + p + "\n")'
docker run -d --name fulfill402-test-pg --env-file .local/pg-admin.env \
  -e POSTGRES_USER=f402_admin -p 127.0.0.1:55432:5432 postgres:17
```

The README PowerShell assignment was also evaluated unchanged before each database-dependent suite. It reads `.local/pg-admin-password` into `F402_TEST_ADMIN_URL` without echoing it. The suites connected successfully; the initial integration failure was unrelated to quoting or database access. Passwords and tokens are referenced only by file and key name; no credential value is in this document.

A log-display encoding error occurred after install had already exited 0. The saved install exit and log were retained, output encoding corrected, and install was not repeated. This capture issue is separate from the first failing verification command above.

## Compose timing, containers and ADR-052

`lab:up --headless` ran from **13:11:15.177 to 13:11:43.231 CET**, including image build, migration, health checks and the final host-side API readiness check: **28.053 s to ready**. The four Compose service containers were:

- `fulfill402-postgres-1`
- `fulfill402-migrate-1` (expected one-shot exit 0)
- `fulfill402-api-1`
- `fulfill402-worker-1`

The purchase created `fulfill402-buyer-cli-run-90944088706f`; Compose removed it automatically (`run --rm`). No buyer daemon container was started. The later standalone test database created the sixth container, `fulfill402-test-pg`.

The documented Compose `lab:run` and purchase both worked. No ADR-052 rule was changed, forwarded-header allowance added, or container exception introduced. F1–F4 controls were not probed through Compose; their host-process paths were exercised by the successful e2e tests and integration retry. Therefore this run does not establish a Compose fault-control 403 result. The Compose buyer command proved paid admission; completion of that particular order was not separately polled.

## Recommendation, not an out-of-scope edit

Make the host dashboard build prerequisite explicit immediately before standalone `pnpm test:integration` in the service-test recipe, or direct readers to complete the earlier no-services `pnpm build` first. The assignment's shortened order exposed that prerequisite. The M7 implementer owns that documentation clarification and a complete in-order README verification; Zoey accepts the gate. `README.md` is unchanged here. The Compose purchase path does not need to be replaced by a host-process path based on the observed results.

## Not run

- `pnpm test:replay`: the assignment's README-listing condition was not met (literal search returned no match).
- The full no-services block: standalone `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm trace:validate`, `pnpm replay:build`, `pnpm replay:preview`. The live dashboard build inside `pnpm test:e2e` was run and is recorded separately above.
- A standalone `pnpm lab:scenarios` evidence run; integration and e2e exercised their own scenarios instead.
- Browser installation: existing Chromium was usable; no download was needed. Firefox/WebKit, Linux-host checks, assistive technology, cold-machine/cold-store installation, GitHub workflow execution or publication.
- Funded Base Sepolia, private RPC or facilitator use, release, tag, push, merge and PR creation.

## Cleanup and retained artifacts

- `pnpm lab:down` exited 0 and removed the four Compose service containers and `fulfill402_lab` network. The one-shot buyer container had already been removed automatically.
- `docker rm -f fulfill402-test-pg` exited 0 (0.843 s); the standalone database was removed.
- After verifying both volumes carry the `com.docker.compose.project=fulfill402` ownership label, `docker volume rm fulfill402_pgdata fulfill402_buyer-state` exited 0 (0.837 s including the ownership checks). These were absent before this run and created by it.
- The final project-container query returned no names; the only running container was the untouched `zoey-remote-auth-1`, still healthy. The verification clone had 0 remaining Node processes.
- The e2e suite's 7 tracked M5 screenshots and summary were restored to `cef5b5e` after preserving the summary outside the clone. Before the three permitted document edits, `git status --porcelain` was clean. No generated M5 artifact is part of the evidence commit.
- Credential-bearing ignored files stay inside the disposable clone until its removal; none is exported. The redacted archive is checked against the generated credential values before export.

The disposable clone is removed after its three-file evidence commit is archived in a local Git bundle. The delivery report records the observed removal result and the evidence commit SHA. The pre-existing package store and Docker build cache remain; the locally built image tag `fulfill402-lab:m1` is deliberately retained. The final report, patch, branch bundle and redacted log archive are deliberate deliverables. No runtime credential file is exported.
