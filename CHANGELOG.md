# Changelog

## Unreleased
- M3a: admission outbox dispatch to pg-boss (outbox id as job id), worker generations with fenced result publication, a locked exhaustion sweep (pre-claim QUEUED -> FAILED via migration 0002, generation- and job-fenced), and a real killed-worker recovery test. Review round 1: the consumer now executes deliveries when no outcome observer is passed, and the sweep cursor keeps exact timestamps. Migration 0002 awaits the conductor's authorization (BLOCKED.md).
- Prepared the repository root and empty private GitHub repository for Claude Code cloud.
- Added shared task-branch policy, Claude instructions/settings, owner integration/setup, and a bounded M0 assignment.
- Reconciled workflow rules and clarified that runtime checks remain pending.
- Added the Phase 0 product, architecture, recovery, testing, implementation, and launch plan.
- Added the improved implementation prompt and owner-controlled Git workflow.
- Added synthetic fixture input and its expected deterministic report.
- Application implementation, runtime tests, funded testnet verification, and public demo remain pending.

