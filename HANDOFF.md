# Fulfill402 — handoff

## Current state — 5 November 2026
- M0, M1 and M2 are merged into `main` (`d59d30a`); see [M0](M0_STATUS.md), [M1](M1_STATUS.md), [M2](M2_STATUS.md).
- **M3a** (admission outbox dispatch, worker generations, fenced execution, exhaustion recovery; D4–D6) is delivered on `agent/fulfill402-m3a-0057`. It awaits the conductor's decision on migration 0002 ([BLOCKED.md](BLOCKED.md)), then review; commands, results and open risks are in [M3_STATUS.md](M3_STATUS.md), decisions in [docs/M3_DECISIONS.md](docs/M3_DECISIONS.md).
- Next task: the conductor decides [BLOCKED.md](BLOCKED.md) (authorize 0002 in M3a, or make D4 depend on M3b); then Codex re-review of M3a and owner integration; afterwards assign **M3b** (reconciler, chain evidence, result reads, T11 restart and T20 upgrade proofs).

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

