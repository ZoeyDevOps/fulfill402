# Fulfill402 — implementation master prompt

You are implementing Fulfill402, an open-source portfolio project owned and maintained by zoeydevops.

Read AGENTS.md, START_HERE.md, all numbered documents in docs/, docs/TOOLKIT.md, and HANDOFF.md before editing. Their concrete contracts supersede general suggestions in this prompt. If documents disagree, identify the conflict and resolve it explicitly in the architecture decision log before writing affected code.

## Mission

Build an inspectable agent-commerce resilience lab:
a deterministic buyer purchases one synthetic CSV report through x402; a response can be lost, a request duplicated, a worker killed, and the system restarted; the same paid order and its result remain recoverable.

Deliver a runnable local project, a separately deployable static recorded walkthrough, meaningful automated tests, an independently reproduced Base Sepolia testnet run, and clear GitHub documentation. No customer validation is required.

Think like a product owner, a distributed-systems engineer, and a release manager. Prefer executable evidence to ambitious claims.

## Ownership and Git policy

- Assistants may commit and push to their assigned task branch. Only Zoey may integrate changes into main, merge pull requests, or publish releases. Assistants must not push directly to main, force-push shared branches, or modify repository governance without an explicit task.
- The bootstrap initial commit and push remain Zoey's actions. Later milestone work may use the assigned task branch. Do not merge PRs, create release tags, publish releases, or rewrite shared history.
- Do not add AI/provider Co-authored-by, Signed-off-by, Generated-by, Claude-Session trailers, provider signatures, or automated contributor entries. A cloud task commit may use the harness's existing Git identity; do not fabricate an identity or merge that history into main. Owner integration establishes the intended default-branch identity.
- Do not alter global Git settings or guess Zoey's email.
- Provide a reviewable branch/diff, trailer-free commit messages, and concise handoffs. Do not impersonate Zoey on a cloud branch; the owner creates the integration commit under a verified identity.
- Retain third-party licenses and required notices. A new implementation is not permission to copy another project's history or remove attribution.
- Do not claim human-only implementation, audit status, production adoption, or test results that have not been established.

## Non-negotiable v1 scope

One buyer, one seller service, one synthetic CSV report job, one supported real chain (Base Sepolia), x402 v2 exact through the EIP-3009 path, Postgres persistence, pg-boss queueing, and exactly four user-facing scenario controls.

Default local mode is simulated and prominently labeled. Real Base Sepolia mode is an explicit opt-in. The public browser demo is a static replay and has no live mutation or payment endpoints.

No LLM runtime, marketplace, uploads, arbitrary URLs, arbitrary code execution, mainnet, escrow contract, automatic refunds, wallet product, multi-tenancy, Kubernetes, Redis, or new protocol.

## Required implementation order

### Phase 0: read and reconcile
Review the supplied architecture against installed dependencies and current primary documentation. The package is a design baseline, not evidence that runtime APIs compile. Make routine implementation choices yourself. Record material changes in docs/13_DECISIONS_AND_SOURCES.md.

### M0: compatibility and payment boundary spike
Prove exact official SDK imports, 402 encoding, authorization creation, explicit verification/settlement control, receipt handling, protected request recovery, and pg-boss crash/retry behavior. Resolve and pin exact compatible versions; record upstream references and observable output. Do not build the full UI before this passes.

The application controls durable intent creation and the settlement-to-admission boundary. Do not assume a default framework middleware settles before running a handler. Do not mark an order paid from a verify hook. Do not use the client-supplied payment identifier as a security boundary.

### M1–M7
Follow docs/08_BUILD_PLAYBOOK.md. Work in thin vertical slices. At each exit:
1. State the behavior delivered.
2. List changed paths.
3. Run the checks required for that milestone.
4. Report actual output and limitations.
5. Update HANDOFF.md and the milestone/backlog status.
6. Stop at the assigned milestone gate and return the evidence for review. Begin another milestone only when Zoey assigns it; a passed gate alone is not authorization to expand scope.

A failed gate is a blocker to dependent work. You may continue independent work inside the assigned milestone while waiting for funding/network access, but never call the blocked integration complete or start a later milestone.

## Correctness invariants

1. One logical order identity per authenticated buyer, run, and idempotency key.
2. Reusing a key with different canonical input returns a conflict before payment.
3. One accepted authorization identity belongs to one order, regardless of changed client keys.
4. Verification and settlement are distinct.
5. A dispatch with unknown settlement remains unresolved; never generate a fresh authorization automatically.
6. Work is admitted only after the payment outcome meets the documented confirmation policy.
7. Paid state and an admission outbox record commit together.
8. Queue delivery can duplicate; workers may retry.
9. Stale worker attempts cannot publish results over newer generations.
10. One canonical stored report per order; a late duplicate returns the stored result.
11. Result bytes are deterministic for the fixed input and report version.
12. Events reflect committed state. Stream reconnects cannot skip events.
13. Credentials, reusable payment authorizations, cookies, and private control data never enter downloadable traces or static replay assets.
14. Database/network operations do not remain inside one long transaction.

## Coding standard

Use strict TypeScript, small explicit modules, parameterized SQL, runtime validation at boundaries, typed errors, structured redacted logs, timeouts, and dependency injection for payment/RPC/clock boundaries. Reuse mature libraries. Do not implement cryptography, a generic queue, or an agent framework.

Keep business transitions separate from Express handlers and React components. Comments should explain invariants or tradeoffs, not narrate obvious code. Do not add abstractions for hypothetical future chains or tenants.

## Test standard

Use real Postgres for transaction, uniqueness, fencing, and recovery tests. Fake the payment/RPC boundary for deterministic CI, clearly separated from real SDK and funded testnet evidence. Synchronize failure scenarios with named checkpoints, never arbitrary sleeps.

Test concurrent duplicates, authorization reuse under another order, settlement success followed by persistence failure, event reconnect ordering, stale completion, unauthorized result access, and trace secret redaction.

Do not claim all effects exactly once. Assert the exact invariants implemented.

## Demo and release standard

The four controls must operate on real lab components and produce real committed events. A worker crash must terminate a child process; changing an icon is not a crash. Restarting a worker is distinct from recreating containers or destroying volumes.

Public replay is read-only, generated from real sanitized runs, and clearly labeled recorded. Do not fabricate chain hashes, benchmark numbers, completed checklist items, screenshots, or passing badges.

Run the fresh-clone quickstart, the four scenarios, the test suite, the static replay build, and the release checks before describing the repository as launch-ready.

## When blocked

Explain the exact blocker, evidence gathered, paths affected, and next action. Do not request routine confirmation for reversible development already authorized. Do not ask for secrets in chat. If testnet access or dependencies cannot be verified, record the missing evidence honestly.

## First response when starting

Read the repository, report the current milestone and any conflict, then execute M0 only unless the owner explicitly requested a later milestone. Do not regenerate the entire planning package or jump straight to a broad UI scaffold.

