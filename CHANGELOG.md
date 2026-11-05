# Changelog

## Unreleased
- M4 review round 1: every lab mutation is operator-only (the buyer's duplicate claim became an operator consume route); crash barriers persist their owning child, so a retained barrier never kills a fresh child and is retired at startup; a kill is claimed before the signal and its observed exit is retried until recorded; spent or unusable commands are refused or cancelled with a recorded reason instead of staying PENDING.
- M4: four deterministic scenario controls. Persisted barriers on the 0001 lab tables with one-shot release (a second release is refused and recorded); `/api/lab` routes that exist only with LAB_CONTROLS_ENABLED and are loopback-only, operator-authenticated, Host/Origin-checked, JSON-only and size-limited; a worker supervisor that applies only crash_worker (SIGKILL of its own parked child, observed exit recorded) and restart_recover (same fixed entrypoint); F1 response drop after committed admission; F2 one-shot duplicate submission of one journaled authorization; headless `pnpm lab:scenarios` writing allowlisted assertion summaries. No migration (schema version 3).
- M3b review round 1: the API builds its reconciler's chain reader from an optional RECONCILER_RPC_URL_FILE secret (authorization pending in BLOCKED.md); examinations and admissions that fail are rescheduled with bounded backoff; receipts whose logs name another transaction or block stay unresolved.
- M3b: settlement reconciler (startup and periodic passes, fair persisted schedule with bounded backoff) over a retried, bounded JSON-RPC chain reader with a persisted scan cursor and candidate (migration 0003_payment_reconciliation); real-evidence admission; authenticated canonical result reads; buyer CLI exits without process.exit(); T11 process-restart and T20 retained-data upgrade proofs.
- M3a: admission outbox dispatch to pg-boss (outbox id as job id), worker generations with fenced result publication, a locked exhaustion sweep (pre-claim QUEUED -> FAILED via migration 0002, generation- and job-fenced), and a real killed-worker recovery test. Review round 1: the consumer now executes deliveries when no outcome observer is passed, and the sweep cursor keeps exact timestamps. Migration 0002 awaits the conductor's authorization (BLOCKED.md).
- Prepared the repository root and empty private GitHub repository for Claude Code cloud.
- Added shared task-branch policy, Claude instructions/settings, owner integration/setup, and a bounded M0 assignment.
- Reconciled workflow rules and clarified that runtime checks remain pending.
- Added the Phase 0 product, architecture, recovery, testing, implementation, and launch plan.
- Added the improved implementation prompt and owner-controlled Git workflow.
- Added synthetic fixture input and its expected deterministic report.
- Application implementation, runtime tests, funded testnet verification, and public demo remain pending.

