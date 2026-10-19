# First Claude task — paste the block below

```text
Execute M0 only for Fulfill402 in zoeydevops/fulfill402. You are the primary implementer; Codex reviews/verifies, and Zoey integrates into main. Inspect Git status, the assigned task branch, and current files before editing. Follow CLAUDE.md and its AGENTS.md import. A milestone assignment authorizes routine implementation decisions within this scope; do not stop at a plan.

Read START_HERE.md, MASTER_PROMPT.md, HANDOFF.md, docs/01_PRODUCT.md through docs/14_ARCHITECTURE_REVIEW.md, docs/TOOLKIT.md, docs/CLAUDE_CLOUD.md, and docs/ASSISTANT_WORKFLOW.md. M0 is defined in docs/08_BUILD_PLAYBOOK.md; F402-001 through F402-003 are its backlog items. Preserve the documented correctness requirements.

Verify Node 24 and an actual Postgres 17 server in this cloud session. Provision only the environment and minimal workspace/spikes needed for M0. Resolve and pin compatible official x402 SDK, viem, pg, pg-boss, TypeScript/test tooling and pnpm versions; record Node patch and Postgres image digest. If Docker is unavailable, record native Postgres 17 server/package provenance and the unverified container path separately. Inspect official docs and installed source/types; do not guess APIs.

Prove real v2 402 challenge encoding/decoding and SDK authorization creation; separate verify/settle calls; receipt/header handling on 202; supported scheme/network checks; repeated paid requests and protected same-order recovery without automatic fresh authorization. Identify the exact integration seam that keeps durable intent/binding before dispatch and paid admission after confirmed settlement. Unknown outcomes must remain unresolved. Never equate simulation or a mocked facilitator with chain settlement.

Against real Postgres 17, reproduce pg-boss child-process death, expiration/redelivery, retry limits/timing, attempt identity, conditional completion, and a stale completion attempt. Measure whether configuration supports the documented recovery target. Preserve result fencing, durable idempotency/outbox, protected result access, and commit-ordered events; do not claim universal exactly-once execution.

Verify Base Sepolia exact EIP-3009 asset, decimals, facilitator support, and RPC configuration from primary metadata. If explicitly available testnet funding/credentials permit it, collect redacted actual settlement evidence; otherwise record the precise funded-proof blocker. Do not obtain secrets through chat or commit raw signed payloads. Funded proof can be deferred as allowed by M0, but remains required before M7/verified-testnet claims.

Deliver minimal reproducible spikes/checks, exact manifests and lockfile, and docs/evidence/compatibility.md containing versions, source URLs/revisions, used signatures/imports, actual commands/results, observed lifecycle ordering, queue measurements, and blocked evidence. Update TOOLKIT.md, relevant decisions/contracts, M0 backlog status, and HANDOFF.md. Record dependency licenses/notices. Keep future command targets clearly separate from implemented commands.

Done: imports compile; actual SDK/header/retry behavior is evidenced; real Postgres/queue crash behavior is measured; the adapter/admission ordering has no hidden assumption; reproducible commands and limitations are documented. An unproven core compatibility gate blocks M0 completion. The separately tracked funded-proof deferral does not count as a pass.

Commit and push only the assigned task branch with the repository attribution settings. Do not impersonate Zoey, push main, force-push shared branches, modify governance, merge, or release. Return branch/base/revision, changed paths, results, and blockers for review. Stop at M0: no M1 application scaffold, full schema, dashboard, later milestones, speculative CI, or release work.
```
