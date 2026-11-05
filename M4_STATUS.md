# M4 scenario controls status (delivered, awaiting review)

M4 is implemented on task branch `agent/fulfill402-m4-2254`, based on `bbf379d` (M3a and M3b merged). It awaits Codex review and owner integration; nothing here implies acceptance, merge or release. M5 (dashboard, timeline) is not started. Decisions: [ADR-051 to ADR-055](docs/M4_DECISIONS.md). Evidence: [docs/evidence/m4-scenarios.md](docs/evidence/m4-scenarios.md) and [docs/evidence/m4-integration-00f1bee.md](docs/evidence/m4-integration-00f1bee.md). Earlier records: [M3](M3_STATUS.md), [M2](M2_STATUS.md), [M1](M1_STATUS.md), [M0](M0_STATUS.md).

## Delivered (the eight playbook items)
1. **Persisted barriers, one-shot commands** (`packages/db/src/lab.ts`, ADR-051): over the 0001 `lab_commands` / `lab_checkpoints` tables, no migration (schema stays at 3). An armed checkpoint is recorded as reached and waited on by polling, with no transaction open; it is released once; a second release is 409 and a `scenario.refused` event. `LAB_BARRIER_TIMEOUT_MS` (default 30 s, max 50 s, below the 60 s job expiry) self-releases a forgotten barrier, recorded `releasedBy: timeout`.
2. **Fixed supervisor** (`apps/worker/src/main.ts`, ADR-053): still forks only `child.ts` with no arguments; with `LAB_CONTROLS_ENABLED` it applies `crash_worker` and `restart_recover` from the database and nothing else. No command channel, socket, shell, PID, path or URL input.
3. **F1 response drop** (`apps/api/src/lab.ts`, `routes.ts`): only a paid request whose payment is SETTLED parks at `after_admission_commit_before_http_response`; after the release the socket is destroyed without a byte.
4. **F2 duplicate submission** (`apps/buyer`): `buyer purchase --lab-duplicate` claims the armed control once and sends the one journaled authorization twice concurrently.
5. **F3 kill**: SIGKILL of the supervisor's own child once parked at `worker_after_claim`; `worker.process_exited` records child PID, sequence, generation, exit code and signal as observed.
6. **F4 new child**: `restart_recover` forks the same entrypoint; pg-boss heartbeat-loss retry and the generation fence publish generation 2. Kill to result 14799 ms (bound 26 s).
7. **F4 full restart with retained volumes**: API and worker host stopped and restarted on the same database and buyer state; generation 2 publishes; the buyer recovers the same order. Kill to result 12041 ms (bound 56 s).
8. **Assertion summaries**: `pnpm lab:scenarios` (headless) writes `docs/evidence/m4-scenario-*.json`, validated by the evidence allowlist and checked against the lab's secrets.

Control routes (`/api/lab`, ADR-052) exist only with `LAB_CONTROLS_ENABLED`: loopback TCP peer only, Host and Origin checked, operator session (the buyer bearer only for its one claim), JSON-only, 16 KiB, fixed bodies. F1 records the guard statuses (401, 401, 403, 400, 400, 400, 400) and that the web bundle has no control path.

## Validation actually run (revision `00f1bee`, Node 24.19.0, disposable PostgreSQL 17)
- `pnpm typecheck`, `pnpm build`: exit 0.
- `pnpm test`: **exit 1**, only `scripts/lab` `doctor.test.ts` (`Node.js >=24.22.0 <25 is required`): an environment failure, not a pass. With `--no-bail`: 244 passed, 1 failed, 7 skipped.
- `pnpm test:integration`: exit 0; db 39, worker 3, payments 2, api 50 = 94.
- `pnpm lab:scenarios`: exit 0; 4 passed; F1, F2, F3, F4 (two passes) all `passed`.
- Not run: Compose / `lab:up`, Playwright, Linux or Node 24.22, funded Base Sepolia.

## Open risks (probe these)
- **Run-scoped controls.** `crash_worker` and `drop_response` arm a run, not an order; with several in-flight orders in one run the first to reach the checkpoint parks. The kill's correlation to an order is found by generation and could name the wrong order in that case (the killed process is always the supervisor's own child). One drop per run and one kill per run and generation (the barrier's unique key); the runner uses a fresh database per scenario.
- **Compose is not covered.** Port-mapped requests are not loopback peers, so the controls refuse under `lab:up` (403). The scenarios ran as host processes.
- **Windows only.** The observed kill is exit code `null`, signal `SIGKILL` (Node on Windows, TerminateProcess). Linux was not run.
- **Recovery timing depends on pg-boss heartbeat supervision** (10 s heartbeat, 5 s monitor). The bounds are asserted, not guaranteed under load.
- Lab mode adds one run-locked transaction to every paid purchase (the barrier check). Off, nothing changes.
- `scenario.*` and `worker.process_exited` events are in the run trace by design (docs/05); the export route and replay are M5/M6 and must allowlist them.
