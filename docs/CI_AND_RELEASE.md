# CI and release specification

M7 adds the PR workflow below as [`.github/workflows/ci.yml`](../.github/workflows/ci.yml). **It has run green on GitHub-hosted runners:** run `43497379955` at `b47d3fb` and run `43498379718` at `0f7b3a1` on draft pull request #13, 23 of 23 steps each (the first in 5 min 12 s; see "First run" below). The workflow is merged into `main` (PR #13, `cd5a15f`) and also runs on every push to `main`; the first such run is `44314670066`. The testnet workflow is not built. The replay deployment is specified under [Static replay deployment](#static-replay-deployment): its workflow is owner-added and is not in the tree at this revision. v0.1.1 is simulation-only (ADR-070, [M7 decisions](M7_DECISIONS.md)).

## Implemented workflow (M7)

| Setting     | Value                                                                                                                                                                                                                                          |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Triggers    | `pull_request` (fork PRs get a read-only token and no secrets) and `push` to `main`. There is no `pull_request_target` and no `workflow_run` trigger.                                                                                          |
| Permissions | `contents: read` for the whole workflow. Checkout runs with `persist-credentials: false`. No step commits, pushes or uploads anything.                                                                                                         |
| Runner      | `ubuntu-24.04`, one job, 45-minute timeout. A newer run on the same PR cancels an older one.                                                                                                                                                   |
| Toolchain   | Node from `.node-version` (24.22.0) through `actions/setup-node`; pnpm from the `packageManager` field (`pnpm@12.14.0`) through Corepack, bundled with Node 24, as in the Dockerfile. A step fails the job if either version differs.          |
| Database    | A `postgres:17.11` service with the same index digest as `compose.yaml`. Its throwaway password is derived from the run id and is not a secret. The integration, scenario and end-to-end suites create and drop their own databases and roles. |

Pinned actions. Each SHA was read on 11 November 2026 from the GitHub API for the latest release tag, through both `/commits/<tag>` and `/git/ref/tags/<tag>`. Both endpoints returned a commit object with the same SHA:

| Action               | Release | Commit SHA                                 |
| -------------------- | ------- | ------------------------------------------ |
| `actions/checkout`   | v7.0.1  | `3d3c42e5aac5ba805825da76410c181273ba90b1` |
| `actions/setup-node` | v7.1.0  | `949feb2413d6458794dcd2491c4babbbce0c15c1` |

Steps, mapped to the jobs listed under "PR workflow":

1. Install: the toolchain check, then `pnpm install --frozen-lockfile --ignore-scripts`.
2. `pnpm typecheck` and `pnpm test`, after the formatting and lint ratchet described above.
3. `pnpm build`. The integration suite starts the API, which serves the built dashboard, so this must precede it; without it the suite fails with `build the dashboard first: pnpm build` (`docs/evidence/m7/fresh-clone-cef5b5e.md`).
4. `pnpm test:integration` against the service database. It includes the F1–F4 scenario suite, which writes no evidence unless `F402_SCENARIO_EVIDENCE_DIR` is set.
5. `pnpm test:replay` (static-only proof) and `pnpm test:e2e` (the dashboard against real API and worker processes), both on Playwright Chromium installed in the job. `test:e2e` rewrites `docs/evidence/m5` in the throwaway checkout, and nothing is committed.
6. `pnpm trace:validate` on the five recorded traces, then [`scripts/ci/secret-scan.sh`](../scripts/ci/secret-scan.sh). The `tracked` mode scans every tracked file, and the `bundle` mode scans the built replay for secret shapes, source maps and lab controls. The scan prints path:line only. The files it skips are the reviewed fixtures listed in the [M7 audit](evidence/m7/authorship-and-tree-audit.md) (B2), and a new match anywhere else fails it.

No dependency cache is configured; every run installs from the registry against the frozen lockfile. No failure evidence is uploaded.

Local validation is recorded in [M7_STATUS.md](../M7_STATUS.md) and [docs/evidence/m7/](evidence/m7/). The workflow file parses with a YAML parser, is tab-free with 2-space indents, uses SHA-pinned actions with `permissions: contents: read`, and calls only scripts that exist. Both pinned action commits were resolved against their upstream repositories through the GitHub API on 11 November 2026: `actions/checkout` `3d3c42e5aac5ba805825da76410c181273ba90b1` and `actions/setup-node` `949feb2413d6458794dcd2491c4babbbce0c15c1`. `actionlint` itself is not installed on this host, so the workflow has not been linted by it. Every step that needs no database ran on Windows with the pinned toolchain and exited 0, and the suites that do need PostgreSQL — `test:integration`, `lab:scenarios` and `test:e2e` — ran from a clean checkout at `9620c63` against a disposable `postgres:17` ([readme-sequence-9620c63.md](evidence/m7/readme-sequence-9620c63.md)). The workflow on GitHub's own runners is no longer unproven: run `43497379955` at `b47d3fb` and run `43498379718` at `0f7b3a1` finished green with 23 of 23 steps (see "First run" below).

**First run, 13 November 2026.** Run `43497379955` on draft pull request #13 at `b47d3fb`: **success**, 5 min 12 s, 23 of 23 steps green — initialize containers, install from the frozen lockfile, format and lint the changed files, typecheck, unit tests, build, integration tests against the PostgreSQL 17 service with the F1–F4 scenarios, trace validation, the scanner controls, the changed-file selector tests, both secret scans, the static replay proof (which includes the accessibility project), and dashboard end-to-end against the local lab processes. The workflow on GitHub's runners is no longer unproven.

## Formatting and linting

The workspace uses `prettier` 3.6.2 for formatting and `eslint` 9.39.1 with `typescript-eslint` 8.48.1 for
linting, both pinned in the root `devDependencies`. Two commands exist at the root:

| Command                 | What it checks                                                         |
| ----------------------- | ---------------------------------------------------------------------- |
| `pnpm run format:check` | prettier over the files this branch changes (`scripts/ci/changed.mjs`) |
| `pnpm run lint`         | eslint, recommended sets, over the changed TypeScript files            |

Both are a **ratchet, not a reformat**. Two hundred and thirty-nine files in the tree predate any formatting
rule, and rewriting them inside a feature branch would bury the change under a diff nobody can review. So
`scripts/ci/changed.mjs` selects the files that differ from the base ref (`FULFILL402_BASE`, else
`origin/<GITHUB_BASE_REF>`, else `origin/main`), includes uncommitted changes so a pre-commit run cannot pass
on a dirty tree, and runs the tool over exactly those, with `--` before the names so a changed file called `--foo.md` is checked instead of being read as an option. New and changed files must be clean from now on; the
existing debt is named here rather than silently grandfathered. The CI job checks out with `fetch-depth: 0`
so the base ref exists.

The remaining debt is a follow-up slice, not a hidden failure: `npx prettier --write .` on the whole tree is
the mechanical fix, and it should be its own commit with nothing else in it.

## PR workflow

Trigger on pull_request and pushes to the owner-selected main branch. Use permissions: contents: read. Pin verified full commit SHAs for third-party actions after checking the actual upstream release.

Jobs:

1. Validate install using Node 24, pinned pnpm, frozen lockfile.
2. Format and lint the files the branch changes (`pnpm run format:check`, `pnpm run lint`), then `pnpm typecheck` and `pnpm test`.
3. Start isolated Postgres and run migration/integration/scenario checks.
4. Build API, worker, buyer, and frontend.
5. Run Playwright smoke against the actual local lab and static replay.
6. Run a reviewed secret scan, including committed replay assets.

Cache only appropriate dependency artifacts. Use isolated per-job databases and a cleanup trap. Set job timeouts. Upload redacted failure evidence only.

Never use pull_request_target to execute incoming code with secrets. Never expose a funded wallet or private RPC secret to fork PRs. Tests should use simulated payments unless the explicit manual testnet workflow is selected.

## Testnet workflow

Manual owner-triggered run only, with a clear environment gate and small spending limits. Record blocked/skipped tests honestly. Keep secret-containing logs and raw signed payloads out of uploaded artifacts. It should not publish a release.

A funded testnet run can also be performed locally; keep sanitized evidence attached to the implementation revision.

## Static replay deployment

The replay will be published to GitHub Pages by `.github/workflows/pages.yml`, which the repository owner adds: a
CI configuration path is owner-only, so it never rides in a feature branch. At the revision that carries this
document the file is not yet in the tree, so the URL answers 404 until the owner adds the workflow, sets
**Settings → Pages → Source = GitHub Actions**, and the first deploy completes. Setting the repository homepage
is a follow-up after publication, not a prerequisite. After that the page serves the five recorded traces under
the `/fulfill402/` base path: playback and scrubbing work, the page carries the recorded-mode label, and it has no
live lab controls (no start, no scenario control, no release).

| Setting     | Value                                                |
| ----------- | ---------------------------------------------------- |
| Trigger     | `push` to `main` and `workflow_dispatch`             |
| Permissions | `contents: read`, `pages: write`, `id-token: write`  |
| Concurrency | group `pages`, `cancel-in-progress: false`           |
| Runner      | `ubuntu-24.04`, 20-minute timeout                    |
| Environment | `github-pages`, with the deployment URL as its `url` |

Steps, in order:

1. Checkout with `persist-credentials: false`; `actions/setup-node` from `.node-version` with the package-manager
   cache off; Corepack pnpm; `pnpm install --frozen-lockfile --ignore-scripts`.
2. Build the replay only: `pnpm --filter @fulfill402/web run replay:build`. The dashboard bundle is never built by
   this workflow.
3. Refuse an API-bearing bundle: the job fails when `apps/web/build/replay` contains `/api/`, `localhost` or
   `127.0.0.1`.
4. `actions/configure-pages`, `actions/upload-pages-artifact` with `path: apps/web/build/replay`, then
   `actions/deploy-pages` pinned to its newest verified release, v5.0.1 at commit
   `368f82528645a54fb793d4d04e342629a3f51346`; the deploy job declares `needs: build`.

The guarantees: the replay bundle is the only artifact and the only thing deployed, and the dashboard bundle is
never published. Only reviewed, sanitized traces are published, and the artifact must contain no live API URL and
no runtime credential. The evidence for that runs in `ci.yml`: `apps/web/test/unit/replay-bundle.test.ts` inspects
the built bundle, `pnpm test:replay` is the static-only proof, and the tracked and bundle secret scans run there.
The Pages workflow cannot enforce a green `ci.yml` for the revision it deploys: a push to `main` goes from build
to deploy while CI for that revision may still be pending, or have failed. Make the gate structural rather than
procedural: protect the `github-pages` environment with required reviewers (the owner), a `main`-only deployment
rule, and **Allow administrators to bypass configured protection rules** disabled, which GitHub leaves on by
default. Required reviewers enforce approval but do not test CI, so a green `ci.yml` for the exact revision is an
explicit condition of that approval. The Pages job scans its own upload for three strings only, and a green
`ci.yml` at the same SHA does not prove the independently built upload passed the bundle scan: the owner workflow
must run the existing bundle scanner against the exact directory it uploads, or verify the artifact digest against
one that passed, and that workflow change stays with the owner. The build job needs `contents: read` only;
`pages: write` and `id-token: write` belong to the deploy job, the only job that publishes.

After the first deployment, verify the direct asset URLs and signed-out access, as
[docs/11_GITHUB_LAUNCH_CHECKLIST.md](11_GITHUB_LAUNCH_CHECKLIST.md) lists; setting the repository homepage is a
follow-up to publication, not a precondition for it.

## Release

Zoey manually reviews main CI, author/trailer history, notices, changelog, and release gates; then tags v0.1.0 and creates the release.

CI must not commit generated docs, dependencies, version bumps, contributor lists, or traces. Assigned task-branch commits are permitted under [owner integration](12_AUTHORSHIP_AND_GIT.md); owner integration controls default-branch authorship. A workflow run is not the same as a source-code contribution, but workflows must still avoid writing unexpected commits.

## Evidence to retain

Compatibility version table; deterministic check results; funded receipt summary; F1–F4 safe traces; report hash; fresh-clone record; actual measured recovery duration; screenshot/video source run; release checklist status.
