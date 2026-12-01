# 08 — Step-by-step implementation playbook

## Schedule

Budget approximately 15–20 focused engineering days plus contingency. The 2–4 week target is a planning target, not a promise. The compatibility spike and funded testnet access can move the schedule.

Order matters: M0 -> M1 -> M2 -> M3 -> M4 -> M5 -> M6 -> M7. Finish one vertical slice before broadening.

## M0 — Prove the hard integrations (1–2 days)

**Goal:** remove SDK and queue uncertainty before building the application.

1. Inspect current official x402 docs, installed TypeScript declarations, and examples.
2. Resolve a compatible exact package set and record package versions, Node version, source revisions, and Docker image digest in docs/evidence/compatibility.md.
3. Build a tiny disposable spike that emits/decodes the real v2 challenge and creates one authorization through the official SDK.
4. Prove separate verify and settle calls, receipt handling, supported-pair check, and explicit paid-order admission ordering.
5. Prove the pinned SDK's treatment of 202 and repeated paid requests. The buyer must not silently sign again.
6. Reproduce pg-boss process death, expiration/redelivery, attempt identity, and conditional completion behavior against Postgres.
7. Verify Base Sepolia token/facilitator/RPC configuration using primary deployment metadata. If funding is available, do the first actual test transfer now.
8. Record the smallest viable API adapter and queue configuration. Delete disposable credentials and do not commit raw signed payloads.

**Files:** root workspace manifests/lockfile, docs/evidence/compatibility.md, small adapter/spike tests, toolkit version table.
**Done:** imports compile; header and payment handling observed; queue crash behavior measured; no unknown ordering assumption remains. Funded proof may remain explicitly blocked, but M7 cannot pass without it.
**Do not:** design the full dashboard or add another chain.

## M1 — Workspace, persistence, and report (2 days)

1. Set up pnpm workspaces and strict TypeScript.
2. Create Express API, worker-host, buyer CLI, and React/Vite app entrypoints.
3. Add Docker Compose with Postgres, API serving the built UI, worker host, and a separate deterministic-buyer container waiting for fixed lab commands. Headless tests disable that daemon before running the same client as a CLI.
4. Add init/up/down/doctor Node scripts. Init creates ignored local credentials without frontend secrets.
5. Write SQL migrations for all application tables and pg-boss setup.
6. Add the synthetic fixture and deterministic report generation.
7. Test report bytes against the golden fixture and test transaction/event ordering.

**Files:** apps/\* entrypoints; packages/contracts, db, report; migrations; compose; scripts.
**Done:** fresh initialization, schema migration, health check, deterministic report, and real DB integration tests pass. No payment claim yet.

## M2 — One idempotent purchase (2–3 days)

1. Implement authenticated intent creation and immutable quote snapshot.
2. Validate fixed input and canonical hashing.
3. Implement the explicitly simulated adapter with a separate persisted settlement journal.
4. Implement SDK-backed Base Sepolia adapter behind the same typed boundary.
5. Bind authorization to one order before dispatch; keep unresolved states distinct.
6. Persist buyer intent/payment journal before network submission.
7. Recover lost responses through status lookup rather than a fresh authorization.
8. Add concurrency, authorization-reuse, wrong-policy, and no-auto-resign tests.

**Files:** packages/payments; API order/purchase routes; buyer journal/client; repositories.
**Done:** simulated purchase yields one admitted order; T01–T04/T14/T16 pass; SDK mode is compile-checked and funded evidence remains tracked.

## M3 — Durable execution and recovery (2–3 days)

1. Commit admission outbox with paid state.
2. Implement retrying outbox dispatch to pg-boss outside application transactions.
3. Implement worker generations, attempt records, pure computation, and fenced result publication.
4. Add startup/periodic settlement reconciler with bounded RPC reads.
5. Implement known-hash and lost-hash reconciliation evidence checks.
6. Make result reads authenticated and canonical.
7. Prove admitted-but-not-enqueued and published-but-not-acknowledged crashes.
8. Prove the settlement-success/DB-write-failure case.

**Files:** queue adapter; dispatcher; reconciler; worker; result repository/routes.
**Done:** T04–T11/T17–T20 pass; one stored report survives retries/restart; unresolved payment never starts work.

## M4 — Four deterministic scenario controls (2 days)

1. Add persisted checkpoint barriers and one-shot command handling.
2. Add fixed worker supervisor; no Docker socket or arbitrary commands.
3. Implement real response drop after committed admission.
4. Implement concurrent duplicate submission using the same persisted buyer intent/payment.
5. Kill worker child at the named checkpoint and record actual exit.
6. Start a new child and let durable queue recovery proceed.
7. Document full service restart retaining volumes.
8. Export machine-readable scenario assertions.

**Done:** all four scenarios run headlessly and produce actual evidence; local recovery duration is measured; controls are authenticated and loopback-only.

## M5 — Dashboard and event timeline (2–3 days)

1. Build the screen contract in docs/09_UI_AND_DEMO.md.
2. Connect cards/counters to real API state.
3. Implement authenticated event fetch stream and cursor reconnect.
4. Enable scenario buttons only when their checkpoint/state permits them.
5. Add event inspector with IDs, safe payload, source, and timestamp.
6. Provide keyboard navigation, reduced motion, readable statuses, and responsive layout.
7. Add Playwright tests for an actual run and unauthorized actions.

**Done:** a reviewer understands one run without reading code; no invented progress; F1–F4 can be triggered from the UI.

## M6 — Real evidence and static replay (1–2 days)

1. Run and record the four implemented scenarios in simulated mode.
2. Run the funded Base Sepolia verification and settlement-to-DB recovery path.
3. Sanitize traces through the same allowlisted export schema.
4. Build the static replay using those trace files.
5. Confirm replay makes no live API, payment, or RPC requests.
6. Record the 90–120 second walkthrough, using only generated/synthetic data.
7. Record real environment, versions, durations, and limitations.

**Done:** fresh visitor can inspect a recorded run without a wallet; developer evidence establishes actual testnet use; no raw credentials/signatures in assets.

## M7 — GitHub launch (1–2 days)

1. Run full checks and fresh-clone instructions on a clean environment.
2. Replace the planning README with accurate launch content.
3. Complete docs and screenshots from the actual UI.
4. Verify license, third-party notices, issue/PR templates, SECURITY.md, and CODEOWNERS.
5. Add CI with exact pinned action SHAs and minimum permissions.
6. Inspect all staged files, traces, and Git author/trailer history.
7. Have Zoey create/review the owner-authored integration commit, integrate into main, merge, tag v0.1.0, and publish the static replay manually. Assigned task branches may be committed and pushed by their assignee; integration follows [owner integration](12_AUTHORSHIP_AND_GIT.md).
8. Test README links, clone commands, replay links, and release archive after publication.

**Done:** every blocking item in docs/11_GITHUB_LAUNCH_CHECKLIST.md is complete. Optional polish is listed separately, never disguised as a requirement.

## Daily rhythm

Choose one task; describe its observable behavior; implement the smallest slice; run the relevant checks; update docs/handoff; give Zoey a reviewable diff and suggested commit message. Keep a running list of blockers and measured evidence. An assignment authorizes routine decisions within that milestone. Stop at its gate for review; do not begin the next milestone without a new assignment.

## If time runs short

Keep the payment/DB invariants, process crash/recovery, authenticated result access, and one complete recorded demo. Simplify styling and animation. Never drop recovery tests to add an LLM, extra chain, or marketplace. If real testnet proof is blocked, label the release as simulation-only and remove verified-testnet claims; this changes the stated v0.1.0 scope and must be recorded explicitly.
