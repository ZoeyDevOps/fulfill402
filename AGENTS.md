# Repository instructions

## Purpose
Fulfill402 is a portfolio resilience lab, not a production payment service. The scope is fixed by docs/01_PRODUCT.md. Begin at START_HERE.md and HANDOFF.md.

## Git ownership
Assistants may commit and push to their assigned task branch. Only Zoey may integrate changes into main, merge pull requests, or publish releases. Assistants must not push directly to main, force-push shared branches, or modify repository governance without an explicit task.

Bootstrap preparation (19 October 2026) left files uncommitted. In a subsequent explicit instruction, Zoey authorized the independent reviewer to execute the initial commit and push on her behalf using her confirmed GitHub-associated identity. This one-time authorization does not permit later direct-main pushes. Later milestones use assigned task branches. Do not create release tags, rewrite shared history, change global Git configuration, invent author identities, add AI/provider attribution trailers, or generate contributor lists. Follow docs/12_AUTHORSHIP_AND_GIT.md for owner integration.

Zoey chooses and verifies the commit email. Never invent a noreply address. Required third-party license notices remain intact.

## Work discipline
Implement one assigned milestone at a time. HANDOFF.md identifies the active milestone; docs/08_BUILD_PLAYBOOK.md defines its scope and gate. A milestone assignment authorizes implementation, dependency selection, bounded spike/setup work, and routine reversible decisions within that scope without repeated confirmation. Stop at its gate; do not start another milestone without a new assignment. Escalate changes to product scope, correctness guarantees, required stack, governance, destructive state changes, or spending beyond the assigned task. Complete independent in-scope work while recording genuine external blockers. Before coding an SDK integration, inspect the installed version and official source/types. Keep docs and behavior consistent. Update HANDOFF.md after each milestone. Report checks actually run. Do not mark a planned or skipped check as passed.

## Architecture
TypeScript, Node 24, React/Vite, Express, node-postgres, Postgres 17, pg-boss. No Redis. All generated report bytes are stored in Postgres. One local buyer and one seller. No LLM required.

A simulated payment adapter is a test/demo boundary, not proof of on-chain verification. Base Sepolia integration uses official x402 SDK components. No mainnet configuration.

## Safety boundaries
Never log or export keys, reusable payment payloads/signatures, tokens, session cookies, full authorization headers, or private RPC URLs. Public replay must contain allowlisted fields only. Lab controls require local administrative access and are absent from the public replay bundle.

No Docker socket mount, privileged container, shell-command endpoint, arbitrary file upload, arbitrary URL fetcher, or arbitrary user-supplied code.

## Correctness
Read docs/03_DATA_AND_STATES.md and docs/04_PAYMENTS_AND_RECOVERY.md before changing order, payment, queue, result, or event code. Preserve short transactions, immutable payment binding, outbox admission, unresolved settlement state, stale-attempt fencing, canonical result uniqueness, and commit-ordered event cursors.

## Tests
No runtime commands exist in the planning-only package. Once implemented, the root scripts in docs/TOOLKIT.md become the canonical interface. Use real Postgres integration tests and deterministic failure checkpoints. Base Sepolia tests require explicit opt-in and must not run on untrusted pull requests.

## Collaboration
An independent reviewer handles bootstrap, review, local verification and troubleshooting. The implementer writes the milestone work. Zoey makes final decisions, integrates into main, merges, and releases. AGENTS.md is the shared instruction source; CLAUDE.md imports it. No non-owner contributor-specific memory file is authoritative. Put portable progress in HANDOFF.md. If multiple tools are used, avoid simultaneous edits to the same milestone. Reviewers return findings; the implementation owner makes the changes.

