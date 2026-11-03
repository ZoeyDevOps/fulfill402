# GitHub issue backlog

These are ready to copy into GitHub. No issues have been created remotely. Create milestone labels and milestones M0–M7 first. All issues are open by design.

| ID | Milestone | Priority | Issue title | Acceptance |
| --- | --- | --- | --- | --- |
| F402-001 | M0 | P0 | Prove and pin official SDK lifecycle | Compiled imports, 402 encoding, authorization, verify/settle separation documented |
| F402-002 | M0 | P0 | Measure pg-boss crash/retry semantics | Child death and eligible retry observed against Postgres |
| F402-003 | M0 | P0 | Verify Base Sepolia asset and facilitator configuration | Supported pair and primary deployment metadata recorded |
| F402-004 | M1 | P1 | Bootstrap strict TypeScript workspace and local scripts | Doctor/init/up/down work on clean environment |
| F402-005 | M1 | P0 | Add durable schema and migration lock | Constraints/migrations tested on real Postgres |
| F402-006 | M1 | P1 | Generate deterministic synthetic CSV report | Golden canonical bytes and hash match |
| F402-007 | M1 | P0 | Implement commit-ordered per-run events | Delayed transactions cannot skip streamed events |
| F402-008 | M2 | P0 | Add authenticated idempotent intents | Concurrent creates return one order; changed body conflicts |
| F402-009 | M2 | P0 | Bind signed authorization identity to order | Changed key/order cannot reuse same payment |
| F402-010 | M2 | P0 | Persist buyer journal and bounded recovery | Ambiguous response never produces a fresh authorization |
| F402-011 | M2 | P1 | Implement explicit simulated payment journal | Restart-safe synthetic outcomes, visibly labeled |
| F402-012 | M2 | P0 | Implement official SDK real adapter | No middleware-order shortcut; real policy validated |
| F402-013 | M3 | P0 | Add paid-admission outbox and dispatcher | Crash at queue handoff recovers |
| F402-014 | M3 | P0 | Add worker attempts and fenced results | Stale worker cannot publish; one result row |
| F402-015 | M3 | P0 | Reconcile unknown settlement outcomes | Success followed by DB failure recovers from chain evidence |
| F402-016 | M3 | P0 | Protect status, result, trace, and controls | Unauthorized access rejected; keys never act as auth |
| F402-017 | M4 | P1 | Add named checkpoint barriers | Scenario synchronization has no arbitrary sleeps |
| F402-018 | M4 | P1 | Implement F1 response loss | Same order and original authorization recover |
| F402-019 | M4 | P1 | Implement F2 concurrent duplicate purchase | One binding and one credited settlement |
| F402-020 | M4 | P1 | Implement F3 actual worker child crash | Supervisor records real process exit |
| F402-021 | M4 | P1 | Implement F4 restart and recover | New generation completes using retained storage |
| F402-022 | M5 | P1 | Build connected timeline dashboard | Cards and counters derive from actual state |
| F402-023 | M5 | P0 | Secure lab controls and export redaction | Origin/auth/Host checks and seeded-secret tests |
| F402-024 | M5 | P1 | Add Playwright live/replay checks | Keyboard, states, reconnect, controls validated |
| F402-025 | M6 | P0 | Capture funded testnet recovery evidence | Redacted real receipt, transfer, order, result hash |
| F402-026 | M6 | P1 | Build read-only recorded walkthrough | No live network/payment/control capability |
| F402-027 | M6 | P2 | Record actual 90–120 second demo | No fabricated footage, hashes, or metrics |
| F402-028 | M7 | P1 | Add pinned minimal-permission CI | Deterministic checks pass on untrusted PRs without secrets |
| F402-029 | M7 | P0 | Reproduce fresh-clone quickstart | Windows and documented environment verified |
| F402-030 | M7 | P0 | Complete launch, license, and authorship audit | Blocking checklist complete; Zoey performs release |

## Status — 19 October 2026
Remote issues have not been created. M0 compatibility is implemented and independently reviewed; owner acceptance and integration are pending:

| ID | Status | Evidence |
| --- | --- | --- |
| F402-001 | Implemented: imports compile; 402 encoding, authorization creation, separate verify/settle, receipt on 202, retry behavior, the binding/admission seam, and authenticated same-order recovery (added in review round 1) evidenced with the official SDK and a stubbed chain boundary | [compatibility evidence](evidence/compatibility.md) §4–5, §10 |
| F402-002 | Implemented: child death, heartbeat/expiry redelivery, retry limit, attempt identity, fenced and stale completion measured against Postgres 17.11 | §6 |
| F402-003 | Partial: asset, decimals, EIP-712 domain, scheme, facilitator, and RPC recorded from official x402 and Base sources; live facilitator check, on-chain reads, and funded proof blocked by the environment's network policy and absent funding | §7–8 |

## Status — 28 October 2026 (M1)
M1 passed independent technical review at `0b24d7c64cbc07e4a25f91d8635e056ba5a19df9`; all five findings are closed. Owner integration remains pending. Evidence: [M1 evidence §8](evidence/m1/README.md#8-independent-technical-acceptance--28-october-2026) and the [portable independent review summary](evidence/m1/independent-review.json).

| ID | Status | Evidence |
| --- | --- | --- |
| F402-004 | Independently verified: strict workspace, entrypoints and shell-free wrappers; actual image build, Compose health/UI, headless buyer exclusion, idempotent init and retained database/journal state pass | §8, `independent-review.json` |
| F402-005 | Implemented: ordered checksummed migrations, advisory lock, separate roles, docs/03 constraints and queue setup tested on PostgreSQL 17.11 | §2, `migrations.json`, `access.json`, `constraints.json` |
| F402-006 | Implemented: golden report bytes and SHA-256 reproduced by independent computation | `report.json` |
| F402-007 | Implemented: database-allocated per-run sequence; delayed, rolled-back and concurrent transactions lose no event | `events.json` |

## Status — 3 November 2026 (M2)
M2 is implemented on task branch `task/m2-purchase`, based on `main` at `e141aa9`; its runtime was validated at `fbd3835`, independently on Windows and with real Docker Compose, and awaits owner integration. Evidence: [M2 evidence](evidence/m2/README.md).

| ID | Status | Evidence |
| --- | --- | --- |
| F402-008 | Implemented: buyer-authenticated intents; 20 concurrent creates give one order (T01); changed input under a key conflicts before payment (T02) | §2, §3 |
| F402-009 | Implemented: the authorization identity is looked up before verification and bound with the order locked before settlement; reuse under another order or key is refused (T03) | §2, §3 |
| F402-010 | Implemented: private phased buyer journal; lost responses, restarts and an API stopped mid-dispatch recover without a new authorization (T14) | §2, §3, §4 |
| F402-011 | Implemented: independently committed simulated settlement journal; a lost admission recovers once (T04), labeled simulated throughout | §2, §3 |
| F402-012 | Compiled and tested against the official SDK with local stubs, not wired: real policy and receipt evidence enforced, trusted payee and origin checked before signing (T16); `base-sepolia` stays refused; funded proof deferred | §2, ADR-040 |

## Issue body template
Problem; scope; dependencies; files likely changed; acceptance criteria; required tests; evidence artifact; exclusions. Avoid large “build everything” issues.

## Suggested milestones
M0 Compatibility; M1 Foundation; M2 Purchase; M3 Recovery; M4 Scenarios; M5 Interface; M6 Evidence; M7 Launch.

The owner can split an issue if it cannot produce a reviewable slice in one session. New scope must not displace a P0 invariant.
