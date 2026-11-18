# README sequence, in order, from a clean checkout at `9620c63`

Tested revision: **`9620c63897bc4f3aaa6ae98891572ce5faceb6dc`** on `agent/fulfill402-m7-1055`.
Clone: `git clone --no-local <local repository> <empty directory>`, then `git checkout` of that revision;
`git status --porcelain` was empty before the first command. Host: Windows 11 Pro 10.0.26200, Git Bash;
Node `24.22.0`, pnpm `12.14.0` first on `PATH`; Docker Engine `29.9.2`, Docker Compose `5.6.1`.

This run exists because the earlier fresh-clone verification (`fresh-clone-cef5b5e.md`) proved the Compose
path but failed at `pnpm test:integration`, and its retry came after `pnpm test:e2e` had built the
dashboard. It did not establish that the corrected instructions work in their documented order.

## Commands, in the README's order, with exits

### No-services block

| Command                                                         | Exit | Result                                                                                                                                                              |
| --------------------------------------------------------------- | ---: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`                                |    0 | 190 packages reused from the store, lockfile unchanged                                                                                                              |
| `pnpm typecheck`                                                |    0 | 11 workspace projects                                                                                                                                               |
| `pnpm test`                                                     |    0 | **295 passed, 7 skipped** across 28 files; the 7 are the platform-gated lab and buyer cases                                                                         |
| `pnpm build`                                                    |    0 | typecheck plus the Vite build of the dashboard                                                                                                                      |
| `pnpm trace:validate -- docs/evidence/m6/8e2c65f/trace-F1.json` |    0 | `valid fulfill402.trace.v1 … 16 events, seq 1..16`                                                                                                                  |
| `pnpm replay:build`                                             |    0 | `apps/web/build/replay` written, `built in 101ms`                                                                                                                   |
| `pnpm replay:preview`                                           |    0 | served `http://127.0.0.1:4402/fulfill402/`; `GET /fulfill402/` returned 200 and `GET /fulfill402/traces/index.json` returned 200; stopped afterwards, port released |

### Disposable PostgreSQL and the test suites

The README's recipe was run unchanged: the password written into `.local/pg-admin-password` and
`.local/pg-admin.env`, `docker run … -p 127.0.0.1:55432:5432 postgres:17`, never echoed.

| Command                                                          | Exit | Result                                                                                                                                      |
| ---------------------------------------------------------------- | ---: | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm build` (the step the README now names before integration)  |    0 | dashboard present before the suite starts the API                                                                                           |
| `pnpm test:integration`                                          |    0 | **121 passed, 0 skipped, 20 files**                                                                                                         |
| `F402_SCENARIO_EVIDENCE_DIR=.local/scenarios pnpm lab:scenarios` |    0 | 4 scenarios passed in 37.7 s, evidence written under the gitignored `.local/`                                                               |
| `pnpm test:e2e`                                                  |    0 | **4 passed** in 25.0 s; rewrote the tracked M5 screenshots, which were restored with `git checkout -- docs/evidence/m5` as the README warns |
| `pnpm test:replay`                                               |    0 | 3 passed; the README does not list this command, the CI workflow runs it                                                                    |

### Compose lab

| Command                                   | Exit | Result                                                                                                             |
| ----------------------------------------- | ---: | ------------------------------------------------------------------------------------------------------------------ |
| `pnpm lab:init`                           |    0 | credential files created under the gitignored `.local/lab/`                                                        |
| `pnpm lab:doctor`                         |    0 | 9 checks, `No problems found.`                                                                                     |
| `pnpm lab:up --headless`                  |    0 | `Fulfill402 lab is ready at http://127.0.0.1:3402`, buyer daemon not running                                       |
| `pnpm lab:run`                            |    0 | created simulated run `a3642209-bdd6-4716-a12d-193e83f2dd61`                                                       |
| `pnpm lab:buyer purchase --run a3642209…` |    0 | `admitted`, payment `SETTLED`, execution `QUEUED`, recovered `false`, order `8a4fa8e8-1f07-4898-b543-a1ed4376fd60` |
| `pnpm lab:down`                           |    0 | lab network removed, named volumes and `.local` kept by design                                                     |

Every documented step exited 0 in the documented order, on this one host.

## What this does not establish

- **A cold machine.** The clone was empty, but the package store was warm (0 downloads) and the Docker
  image layers were partly cached. Cold-network acquisition is not proved.
- **Linux, macOS, Firefox, WebKit and assistive technology.** Chromium on Windows only.
- **The funded Base Sepolia path.** Out of scope under ADR-070; no payment in this run left the simulated
  adapter.
- **A published replay.** `replay:build` and `test:replay` ran locally; nothing was published.

## State left behind

The disposable PostgreSQL container was removed. `pnpm lab:down` deliberately keeps the named volumes
`fulfill402_pgdata` and `fulfill402_buyer-state` and the `.local/` files; both volumes and the ignored
`.local/` directory remain on the verification host and are named here so their presence is not a surprise.
The checkout is clean at the tested revision.
