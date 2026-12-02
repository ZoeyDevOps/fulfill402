# Fulfill402 — start here

**Owner and maintainer:** [zoeydevops](https://github.com/zoeydevops)  
**Tagline:** A crash-recovery playground for paid AI-agent jobs over x402.  
**Package date:** 19 October 2026  
**Status:** M0–M7 are merged into `main` (the M7 merge is `cd5a15f`, PR #13; the release record is `1ad90e6`, PR #14); v0.1.0 is the first release (the owner cuts the tag at publication) and is simulation-only — every payment comes from the simulated adapter. See [M7_STATUS.md](M7_STATUS.md).

This is a portfolio engineering project. It needs no pilot customers, proprietary dataset, paid LLM subscription at runtime, or real customer information. Its evidence comes from a runnable lab with simulated payments, reproducible failures, and honest documentation. A funded testnet integration is not part of v0.1.0 ([ADR-070](docs/M7_DECISIONS.md)).

## What you are building, in plain English

A small program buys a report. A payment buys a persistent order, not a fragile connection. You deliberately break the connection or stop the worker. After recovery, the buyer can find the same order and download the result.

The web interface explains what happened with real application events. A separate, static browser walkthrough replays a sanitized recording of a real run; it cannot move funds or crash services.

## The decisions already made

| Area                 | Decision                                                                                       |
| -------------------- | ---------------------------------------------------------------------------------------------- |
| Language and runtime | TypeScript, strict mode; Node.js 24 LTS                                                        |
| Frontend             | React 19, Vite, plain CSS; no additional UI framework required                                 |
| Backend              | Express; node-postgres; explicit SQL migrations                                                |
| Durable queue        | pg-boss, sharing Postgres 17 with application data                                             |
| Payment              | x402 v2, EVM exact, EIP-3009 path; Base Sepolia only                                           |
| Default experience   | Deterministic simulated payment adapter; no real money or faucets                              |
| Real integration     | Optional Base Sepolia profile using official x402 SDKs; not built in v0.1.0 (ADR-070)          |
| Result storage       | Small canonical JSON report stored in Postgres                                                 |
| Live timeline        | Same-origin authenticated fetch stream using SSE framing, plus cursor replay                   |
| Public demo          | Static read-only replay, deployed separately from the live backend                             |
| Development          | pnpm workspaces, Docker Compose, Windows-friendly Node scripts                                 |
| Quality checks       | Vitest, real Postgres integration tests, Playwright                                            |
| License              | MIT, copyright zoeydevops                                                                      |
| Git workflow         | Assistants commit/push assigned task branches; Zoey integrates into main, merges, and releases |

Exact package versions and SDK APIs must be proven and pinned in milestone M0. Do not invent them from this document. See [toolkit](docs/TOOLKIT.md).

## Read these first

1. [Product and scope](docs/01_PRODUCT.md) — what belongs in v1.
2. [Architecture](docs/02_ARCHITECTURE.md) — what talks to what and why.
3. [Data and state](docs/03_DATA_AND_STATES.md) — what must survive a crash.
4. [Payment and recovery](docs/04_PAYMENTS_AND_RECOVERY.md) — the hard correctness boundary.
5. [Step-by-step build plan](docs/08_BUILD_PLAYBOOK.md) — implement in this order.
6. [GitHub launch checklist](docs/11_GITHUB_LAUNCH_CHECKLIST.md) — release gates.
7. [Authorship workflow](docs/12_AUTHORSHIP_AND_GIT.md) — keep your commits attributed correctly.

The rest of the documents supply the detailed contracts, tests, security model, UI, demo script, and architecture decisions.

## How to use your coding assistants

1. Use the root of your clone — the directory that contains `package.json` and `pnpm-workspace.yaml`. The planning package has been flattened into it.
2. Zoey reviews and performs the initial commit/push using [owner setup](docs/OWNER_SETUP.md).
3. Keep the planning README until the application is runnable.
4. Paste the [M0 assignment](docs/tasks/M0_CLAUDE_TASK.md). It authorizes M0 only, including routine implementation choices in that scope.
5. Claude implements on its assigned task branch and updates [HANDOFF.md](HANDOFF.md). Codex independently reviews and verifies the finished work.
6. Zoey reviews evidence and prepares the owner-authored integration commit using [authorship workflow](docs/12_AUTHORSHIP_AND_GIT.md).
7. Assign M1 through M7 one at a time after reviewing each gate. One session edits a milestone; another may review its completed diff.
8. Zoey alone integrates into main, merges, and releases. The bootstrap makes no commit or push.
9. Publish only after the release checklist is genuinely checked.

The owner-facing process is in [owner integration](docs/12_AUTHORSHIP_AND_GIT.md) (task branches and integration), [the build playbook](docs/08_BUILD_PLAYBOOK.md) (milestone scope and gates) and [the launch checklist](docs/11_GITHUB_LAUNCH_CHECKLIST.md) (release gates). A milestone task authorizes its implementation within the documented scope without routine confirmation. Stop at the assigned milestone boundary or a consequential unresolved conflict; do not weaken requirements to pass a gate.

## The three most important rules

- **Verified is not settled.** A valid payment authorization is not a completed transfer.
- **A timeout is not proof of failure.** An uncertain payment must be reconciled before proposing another payment.
- **A queue does not make all effects exactly once.** Order identity, payment identity, attempt fencing, and result uniqueness are separate controls.

## What this package gives you

An improved master prompt, product requirements, architecture and state diagrams, API contracts, failure specifications, testing plan, toolkit and repository map, build milestones, GitHub issue backlog, launch checklist, task-branch and owner-integration workflow, issue/PR templates, license, synthetic sample input, and its expected report.

The planning documents remain the contract. What each milestone built, and what was and was not verified, is in the M0–M7 status files. The [review](docs/14_ARCHITECTURE_REVIEW.md) identified the evidence to collect during implementation.
