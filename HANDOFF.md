# Fulfill402 — handoff

## Current state — 6 November 2026 (M5, review round 1)
- M0–M4 are merged into `main` (`41dbc44`). M5 has no blocker; no BLOCKED.md entry was added.
- **M5** (dashboard and event timeline) is on `agent/fulfill402-m5-1538`, base `41dbc44`, code revision `d7f9712` (review round 1 fixes on top of `5dc1c7c`). Status, the round-1 table, risks and commands: [M5_STATUS.md](M5_STATUS.md). Decisions: ADR-056 to ADR-062 in [docs/M5_DECISIONS.md](docs/M5_DECISIONS.md). Evidence: [docs/evidence/m5-ui.md](docs/evidence/m5-ui.md), [docs/evidence/m5/](docs/evidence/m5/) (screenshots, `playwright-summary.json`), [docs/evidence/m5-integration-d7f9712.md](docs/evidence/m5-integration-d7f9712.md) (first delivery: `m5-integration-5dc1c7c.md`).
- Paths: `packages/contracts/src/dashboard.ts`, `packages/db/src/{dashboard,lab}.ts`, `apps/api/src/{dashboard,lab,routes,main}.ts`, `apps/buyer/src/{cli,main}.ts` (`buyer follow`), `apps/web/src/{Dashboard,Timeline}.tsx`, `apps/web/src/{view,stream,api,lab-controls}.ts`, `apps/web/test/unit/dashboard.test.ts`, `apps/web/test/e2e/*`, `apps/web/playwright.config.ts`, `apps/api/test/integration/dashboard.test.ts`, root `test:e2e` script. M4 F1's bundle check is narrowed to `controls_only_in_live_lab_chunk` (ADR-059). No migration (schema version 3). New dev dependency: `@playwright/test` 1.64.1 (Chromium only).
- Checks on Node 24.19.0 (below the required 24.22.0) with a disposable PostgreSQL 17.11: typecheck, build, `test:integration` (111) and `test:e2e` (3, Chromium; purchase driven through the page) exit 0. `pnpm test` exits 1 only from `doctor.test.ts`'s Node-version check (environment, not a pass). Not run: Compose/`lab:up`, Firefox/WebKit, assistive technology, Node 24.22, Linux, funded Base Sepolia.
- Next task: Codex re-review of M5 round 1, then owner integration. M6 is not started.
- Suggested integration commit message: "Add the operator dashboard with a cursor-resumed event stream, a page-driven purchase, gated F1-F4 controls and Playwright evidence (M5)".

## Previous state — 5 November 2026 (M4)
- M0–M3 are merged into `main` (`bbf379d`). [BLOCKED.md](BLOCKED.md) is the resolved M3b record (ADR-050); M4 has no blocker.
- **M4** (four deterministic scenario controls) is delivered on `agent/fulfill402-m4-2254`, base `bbf379d`, code revision `8972eea` (review round 1 fixes on top of `00f1bee`). Status, risks and commands: [M4_STATUS.md](M4_STATUS.md). Decisions: ADR-051 to ADR-055 in [docs/M4_DECISIONS.md](docs/M4_DECISIONS.md). Evidence: [docs/evidence/m4-scenarios.md](docs/evidence/m4-scenarios.md), the five `docs/evidence/m4-scenario-*.json` summaries and [docs/evidence/m4-integration-8972eea.md](docs/evidence/m4-integration-8972eea.md) (round 1; first delivery: `m4-integration-00f1bee.md`).
- Paths: `packages/db/src/lab.ts`, `apps/api/src/lab.ts` (+ `app.ts`, `routes.ts`, `main.ts`), `apps/worker/src/{main,child,lab-supervisor}.ts`, `apps/buyer/src/{cli,main,purchase-client}.ts`, `packages/contracts/src/{config,events,constants}.ts`, `apps/api/test/integration/scenarios.test.ts`, `apps/worker/test/integration/lab-supervisor.test.ts`, `packages/db/test/integration/lab.test.ts`, `scripts/lab/scenarios.ts`, root `lab:scenarios` script. No migration (schema version 3).
- Checks on Node 24.19.0 (below the required 24.22.0) with a disposable PostgreSQL 17: typecheck, build, `test:integration` (102) and `lab:scenarios` (4) exit 0. `pnpm test` exits 1, only from `doctor.test.ts`'s Node-version check (environment, not a pass). Not run: Compose/`lab:up`, Playwright, Node 24.22, Linux, funded Base Sepolia.
- Review round 1 (Codex, four blocking findings) is fixed; see the table in M4_STATUS.md. Next task: Codex re-review of M4, then owner integration. M5 is not started.
- Suggested integration commit message: "Add the four deterministic scenario controls with persisted barriers, a fixed supervisor and headless F1-F4 evidence (M4)".

## Bootstrap record — 19 October 2026 (historical)
- Bootstrap prepared for Claude Code cloud; **M0 is the next implementation assignment, not completed**.
- Actual root: `C:\Users\Zoey\Projects\x402`. The 43-file planning package was relocated from `Fulfill402-Project-Kit\Fulfill402` into this root after checking paths, collisions, parent/nested Git state, and existing work. Its useful content, fixture bytes, and notices were retained.
- The repository uses `main`; `origin` is `https://github.com/ZoeyDevOps/fulfill402.git`. Zoey explicitly authorized the initial commit and push after reviewing the bootstrap handoff. Git refs and remote metadata are the authoritative publication record.
- [GitHub repository](https://github.com/ZoeyDevOps/fulfill402) remains PRIVATE. Authenticated CLI login: `ZoeyDevOps`, ADMIN access. Initial publication uses `ZoeyDevOps <299224361+ZoeyDevOps@users.noreply.github.com>` for author and committer. No merge, release, deployment, issues, or CI workflow was created.
- No production application, package manifests/lockfile, Compose file, installed dependency set, tests, SDK compilation, queue run, Docker run, or funded testnet transaction exists from this bootstrap.
- Shared policy is [AGENTS.md](AGENTS.md); [CLAUDE.md](CLAUDE.md) imports it. Claude implements one assigned milestone on its task branch; Codex reviews/verifies/troubleshoots; Zoey integrates into main, merges, and releases. The initial commit/push are a one-time explicit owner-authorized action; later implementation must stay on task branches.

## Bootstrap next task (historical; completed)
1. Confirm `main` is available on the private remote. The [initial publication procedure](docs/OWNER_SETUP.md) is owner-authorized; do not repeat the initial commit or request a personal email.
2. Connect the private repository to Claude using [cloud setup](docs/CLAUDE_CLOUD.md).
3. Paste [the complete M0 assignment](docs/tasks/M0_CLAUDE_TASK.md). Scope: SDK, database, and queue compatibility verification only, as defined in [M0](docs/08_BUILD_PLAYBOOK.md).
4. Claude returns a task branch, minimal reproducible spikes, exact pins/lockfile, and `docs/evidence/compatibility.md`. Codex reviews and reproduces relevant evidence; Zoey uses [controlled owner integration](docs/12_AUTHORSHIP_AND_GIT.md) before assigning M1.

## Fixed decisions
- Node 24 LTS, strict TypeScript, Postgres 17, node-postgres, pg-boss; no Redis.
- One buyer, one seller, one fixed CSV report, exactly four fault scenarios.
- Simulated payments by default, explicitly labeled. Optional Base Sepolia exact EIP-3009 through official x402 SDKs; no mainnet or runtime LLM.
- Immutable authorization/order binding, unresolved payment recovery, durable paid-admission outbox, retried workers with generation fencing, protected canonical report bytes in Postgres, commit-ordered events.
- Read-only static public replay from sanitized actual evidence; no universal exactly-once execution claim.

## Remaining uncertainties and owner actions
- The repository-local name is `ZoeyDevOps`; the selected privacy-safe email is `299224361+ZoeyDevOps@users.noreply.github.com`. This exact address was found in existing commits attributed by GitHub to `ZoeyDevOps`, and the authenticated account ID was independently confirmed as `299224361`. The personal email is not used in Git configuration, files, or commit metadata. No account privacy settings or token scopes changed.
- Branch rules are not enabled. GitHub returned a private-repository plan restriction (HTTP 403) on rulesets. See solo-maintainer settings in [owner setup](docs/OWNER_SETUP.md); no CI checks exist yet.
- Claude connection, actual cloud runtime/settings loading, Node 24 provisioning, Postgres 17 startup, Docker/image access, and exact dependency compatibility remain untested. Official cloud tool defaults do not establish this project's required stack.
- Official SDK lifecycle/202/retry/reconciliation behavior and pg-boss retry/expiration/attempt semantics remain M0 evidence gates.
- Exact Node patch, pnpm/packages, and Postgres image digest remain to be pinned at M0; native cloud database tests also require server/package provenance and do not verify the container path. Funded proof may be explicitly deferred under M0 for unavailable access; it is still required before M7/verified-testnet claims.

## Bootstrap checks
See [bootstrap evidence](docs/evidence/bootstrap.md) for the validation actually performed. [PACKAGE_REVIEW.md](PACKAGE_REVIEW.md) records the earlier package review only. No runtime/test/CI success is claimed by bootstrap.

## Update after every milestone/session
- Assigned milestone, date, branch, base revision, delivered revision:
- Behavior delivered and paths changed:
- Exact commands/checks, results, and safe evidence artifacts:
- Skipped/blocked checks and their next resolution step:
- Decisions/contracts changed:
- Review findings addressed:
- Next concrete task within the assignment, or gate awaiting owner review:
- Trailer-free suggested integration commit message:

