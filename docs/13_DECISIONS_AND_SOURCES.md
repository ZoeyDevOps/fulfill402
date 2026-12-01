# 13 — Architecture decisions and source register

Planning baseline: 19 October 2026. External references describe upstream behavior; the architecture is an original project design. M0 must record the exact installed version/source revision used.

## ADRs

| ID      | Decision                                                                                                                             | Tradeoff                                                                       |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| ADR-001 | Portfolio resilience lab with fixed job                                                                                              | Small reproducible scope; no commercial platform claim                         |
| ADR-002 | One real chain, Base Sepolia exact EIP-3009                                                                                          | Narrow compatibility; easier evidence                                          |
| ADR-003 | Explicit simulated default plus real testnet profile                                                                                 | Zero-cost reproducibility; modes must never be confused                        |
| ADR-004 | Postgres 17 + pg-boss                                                                                                                | One durable infrastructure dependency; queue semantics still need testing      |
| ADR-005 | Direct SQL with node-postgres                                                                                                        | Visible transactions; migrations are maintained explicitly                     |
| ADR-006 | Intent before payment and explicit lifecycle coordination                                                                            | Slightly more application code; avoids middleware-order assumptions            |
| ADR-007 | Unique authorization-to-order binding                                                                                                | Durable replay barrier; requires retained state                                |
| ADR-008 | Unresolved payment state and reconciliation                                                                                          | Honest ambiguity; may wait rather than declare failure                         |
| ADR-009 | Admission outbox with duplicate-tolerant worker                                                                                      | Durable handoff; notifications can repeat                                      |
| ADR-010 | Generation fencing and one result row                                                                                                | Retries allowed; no universal exactly-once execution                           |
| ADR-011 | Report bytes stored in Postgres                                                                                                      | Simple atomic publication; only small fixed reports                            |
| ADR-012 | Per-run transaction/event serialization                                                                                              | Correct cursor replay; deliberate low-throughput lab design                    |
| ADR-013 | Fixed child supervisor, no Docker socket                                                                                             | Actual process failure without host-control endpoint                           |
| ADR-014 | Static read-only public replay                                                                                                       | Easy public access; interactive faults remain local                            |
| ADR-015 | Assistant task branches, owner-authored default-branch integration, manual releases                                                  | Enables Claude cloud; Zoey verifies squash author/committer/trailers           |
| ADR-016 | MIT with dependency notices                                                                                                          | Permissive distribution; notices still required                                |
| ADR-070 | v0.1.0 is simulation-only; funded Base Sepolia (M6 item 2, checklist C) stays open and owner-gated ([M7 decisions](M7_DECISIONS.md)) | Honest scope; no verified-testnet claim until an owner-authorized funded slice |

ADR-017 onward are recorded in the milestone decision files, docs/M0_DECISIONS.md through docs/M7_DECISIONS.md.

## SDK and protocol sources

- [Official x402 repository](https://github.com/x402-foundation/x402) — reference packages, examples, and specifications.
- [x402 v2 specification](https://github.com/x402-foundation/x402/blob/main/specs/x402-specification-v2.md) — message and facilitator contract.
- [Exact scheme specification](https://github.com/x402-foundation/x402/blob/main/specs/schemes/exact/scheme_exact.md) — payment/replay semantics.
- [Lifecycle hooks](https://docs.x402.org/advanced-concepts/lifecycle-hooks) — verification and settlement phases; hook ordering must be checked against the installed version.
- [Facilitator concepts](https://docs.x402.org/core-concepts/facilitator) — pending settlements and reconciliation behavior.
- [Payment identifier extension](https://docs.x402.org/extensions/payment-identifier) — application retry/idempotency context; not a substitute for signed identity.
- [Official SDK source tree](https://github.com/x402-foundation/x402/tree/main/typescript) — inspect exact imports during M0.
- [ERC-3009](https://eips.ethereum.org/EIPS/eip-3009) — authorization structure and token events.

## Runtime, queue, and database sources

- [Node release policy](https://nodejs.org/en/about/previous-releases) — Node 24 is an LTS line at the planning date.
- [pg-boss source/docs](https://github.com/timgit/pg-boss) — current queue behavior and setup.
- [pg-boss workers](https://github.com/timgit/pg-boss/blob/master/docs/api/workers.md) — worker and attempt behavior.
- [pg-boss jobs](https://github.com/timgit/pg-boss/blob/master/docs/api/jobs.md) — completion/failure and current-attempt checks.
- [node-postgres transactions](https://node-postgres.com/features/transactions) — use the same checked-out client for a transaction.
- [Postgres explicit locking](https://www.postgresql.org/docs/17/explicit-locking.html) — lock ordering and row locks.
- [Docker Compose startup order](https://docs.docker.com/compose/how-tos/startup-order/) — readiness checks, not just container ordering.
- [Playwright CI](https://playwright.dev/docs/ci) — browser testing in CI.

## GitHub and licensing sources

- [Commit email](https://docs.github.com/en/account-and-profile/how-tos/email-preferences/setting-your-commit-email-address)
- [Co-authored commits](https://docs.github.com/en/pull-requests/how-tos/commit-changes/creating-a-commit-with-multiple-authors)
- [Contributor graph](https://docs.github.com/en/repositories/viewing-activity-and-data-for-your-repository/viewing-a-projects-contributors)
- [GitHub Actions security](https://docs.github.com/en/actions/security-for-github-actions/security-guides/security-hardening-for-github-actions)
- [MIT license](https://opensource.org/license/mit)

## Related work

[Cleared Jobs](https://github.com/clearedink/cleared-jobs), [Tangle](https://docs.tangle.tools/developers/blueprint-runner/x402), and [XDR](https://github.com/Shashwat-Nautiyal/XDR--X402-Development-Runtime) are related examples of paid-job or failure-testing approaches. Their existence does not prevent an original portfolio implementation. Do not copy their code or history without reviewing license obligations. No source from those repositories was imported into this planning package.

## Compatibility record required at M0

Record exact package name/version, engine requirements, source URL/revision, installed type signature used, import path, observed handler ordering, receipt behavior, test command/output, date, and any blocked test.

Package metadata could not be fetched from the authoring shell because registry DNS was unavailable. No exact dependency-version claim or live SDK validation is made by this package.

## Change record template

Decision/date; observed incompatibility; options considered; chosen behavior; affected guarantees; test evidence; docs changed. Routine cosmetic choices do not need a new ADR.

## Bootstrap workflow reconciliation — 19 October 2026

ADR-015 now permits assigned assistant task-branch commits/pushes while Zoey creates the inspected owner-authored integration commit and controls main, merges, and releases. The bootstrap itself remains uncommitted. At bootstrap AGENTS.md was authoritative and CLAUDE.md imported it; both were removed on 1 December 2026 (next section). Official Claude settings and cloud documentation were verified, with source links and validation in docs/evidence/bootstrap.md. The payment evidence wording now matches the existing M0 playbook allowance for explicitly deferred funded proof; no payment/recovery guarantee was weakened. M0 remains the next assignment, with no implementation evidence claimed.

## Agent-instruction surface removed — 1 December 2026

Decision: before the repository is made public, delete the files that told coding assistants how to work inside it — `AGENTS.md`, `CLAUDE.md`, `BLOCKED.md`, `.claude/settings.json`, `docs/ASSISTANT_WORKFLOW.md` and `docs/CLAUDE_CLOUD.md` — rather than publish them. The rules in them that still bind anyone are owner-facing and live in [docs/12](12_AUTHORSHIP_AND_GIT.md) (task branches and owner integration), [docs/08](08_BUILD_PLAYBOOK.md) (milestone scope and gates), [docs/11](11_GITHUB_LAUNCH_CHECKLIST.md) (release gates) and [CONTRIBUTING.md](../CONTRIBUTING.md). `BLOCKED.md` held two resolved decisions, which remain ADR-045 and ADR-050 in [M3 decisions](M3_DECISIONS.md). Affected guarantees: none; no product behaviour, contract or check changed. Evidence: `git ls-files` lists none of the six paths and no Markdown file links to them. The removed files remain readable in Git history.
