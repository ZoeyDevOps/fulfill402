# M4 scenario controls status (merged, PR #6 `41dbc44`)

M4 is implemented on task branch `agent/fulfill402-m4-2254`, based on `bbf379d` (M3a and M3b merged). It awaits the independent reviewer review and owner integration; nothing here implies acceptance, merge or release. M5 (dashboard, timeline) is not started. Decisions: [ADR-051 to ADR-055](docs/M4_DECISIONS.md). Evidence: [docs/evidence/m4-scenarios.md](docs/evidence/m4-scenarios.md) and [docs/evidence/m4-integration-8972eea.md](docs/evidence/m4-integration-8972eea.md) (review round 1; the first delivery's record is [m4-integration-00f1bee.md](docs/evidence/m4-integration-00f1bee.md)). Earlier records: [M3](M3_STATUS.md), [M2](M2_STATUS.md), [M1](M1_STATUS.md), [M0](M0_STATUS.md).

## Delivered (the eight playbook items)

1. **Persisted barriers, one-shot commands** (`packages/db/src/lab.ts`, ADR-051): over the 0001 `lab_commands` / `lab_checkpoints` tables, no migration (schema stays at 3). An armed checkpoint is recorded as reached and waited on by polling, with no transaction open; it is released once; a second release is 409 and a `scenario.refused` event. `LAB_BARRIER_TIMEOUT_MS` (default 30 s, max 50 s, below the 60 s job expiry) self-releases a forgotten barrier, recorded `releasedBy: timeout`.
2. **Fixed supervisor** (`apps/worker/src/main.ts`, ADR-053): still forks only `child.ts` with no arguments; with `LAB_CONTROLS_ENABLED` it applies `crash_worker` and `restart_recover` from the database and nothing else. No command channel, socket, shell, PID, path or URL input.
3. **F1 response drop** (`apps/api/src/lab.ts`, `routes.ts`): only a paid request whose payment is SETTLED parks at `after_admission_commit_before_http_response`; after the release the socket is destroyed without a byte.
4. **F2 duplicate submission**: the operator arms and consumes `duplicate_purchase` once; `buyer purchase --lab-duplicate` sends the one journaled authorization twice concurrently. The buyer has no lab route.
5. **F3 kill**: SIGKILL of the supervisor's own current child, only for a barrier that child recorded (persisted owner); the kill is claimed before the signal and `worker.process_exited` records child PID, sequence, generation, exit code and signal as observed, retried until it is stored.
6. **F4 new child**: `restart_recover` forks the same entrypoint; pg-boss heartbeat-loss retry and the generation fence publish generation 2. Kill to result 14788 ms (bound 26 s).
7. **F4 full restart with retained volumes**: API and worker host stopped and restarted on the same database and buyer state; generation 2 publishes; the buyer recovers the same order. Kill to result 12041 ms (bound 56 s).
8. **Assertion summaries**: `pnpm lab:scenarios` (headless) writes `docs/evidence/m4-scenario-*.json`, validated by the evidence allowlist and checked against the lab's secrets.

Control routes (`/api/lab`, ADR-052) exist only with `LAB_CONTROLS_ENABLED`: loopback TCP peer only, Host and Origin checked, operator session for every mutation (the buyer bearer is refused on every lab route), JSON-only, 16 KiB, fixed bodies. F1 records the guard statuses (401, 401, 403, 400, 400, 400, 400) and that the web bundle has no control path.

## Review round 1 (the independent reviewer, REQUEST_CHANGES on `9ed8241`)

| Finding                                                                                  | Fix                                                                                                                                                                                                                                                                                                   | Regression                                                                                                                                                                                                      |
| ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A buyer-authenticated lab mutation consumed `duplicate_purchase`, and accepted no Origin | The buyer claim route is removed; the operator consumes the command (`POST …/commands/duplicate-purchase/consume`, operator session and Origin); the buyer flag sends its copies without any lab request                                                                                              | F2 probes the four scenario routes, consume and release with the buyer bearer (no Origin, Origin) and the operator session without Origin: 401, 401, 403 on each, no command created; the old claim path is 404 |
| A retained crash barrier could kill a fresh child                                        | Each child gets an incarnation (`WORKER_CHILD_INCARNATION`), persisted as the barrier's `owner` in its own transaction; the supervisor kills only for a barrier owned by its live current child and retires any other (released, command cancelled, `barrier_obsolete`), at startup and on every pass | `lab-supervisor.test.ts`: a fresh real child stays alive beside a retained barrier, which is retired and re-armable; startup retires retained barriers                                                          |
| A failed exit record lost the observed exit                                              | The kill is claimed before the signal (`claimKill`); the observed exit stays in memory and `recordExit` (idempotent per incarnation) is retried first by every pass; no kill or restart is applied meanwhile                                                                                          | `lab-supervisor.test.ts`: injected write failure after a real SIGKILL; the restart waits; the next pass records the exit once, then restarts                                                                    |
| Accepted commands could stay PENDING for ever                                            | Arming a spent drop is refused (`checkpoint_already_used`); release, timeout, a checkpoint-key conflict or obsolescence cancel the crash command with the reason recorded                                                                                                                             | `packages/db/test/integration/lab.test.ts`, five cases                                                                                                                                                          |

The two nonblocking notes (a production-entrypoint test with controls off; F1's disconnect inferred from `recovered`) are left for a later round.

## Validation actually run (revision `8972eea`, Node 24.19.0, disposable PostgreSQL 17)

- `pnpm typecheck`, `pnpm build`: exit 0.
- `pnpm test`: **exit 1**, only `scripts/lab` `doctor.test.ts` (`Node.js >=24.22.0 <25 is required`): an environment failure, not a pass. With `--no-bail`: 244 passed, 1 failed, 7 skipped.
- `pnpm test:integration`: exit 0; db 44, worker 6, payments 2, api 50 = 102 (the first delivery ran 94 on `00f1bee`).
- `pnpm lab:scenarios`: exit 0; 4 passed; F1, F2, F3, F4 (two passes) all `passed`.
- Not run: Compose / `lab:up`, Playwright, Linux or Node 24.22, funded Base Sepolia.

## Open risks (probe these)

- **Run-scoped controls.** `crash_worker` and `drop_response` arm a run, not an order; with several in-flight orders in one run the first to reach the checkpoint parks (the barrier event names that order). One drop per run and one kill per run and generation (the barrier's unique key; a collision cancels the command); the runner uses a fresh database per scenario.
- **A supervisor that dies between claiming a kill and recording the exit** leaves the claim without an exit record; the next supervisor retires the barrier. The exit itself is then unknown, and nothing is invented for it.
- **Compose is not covered.** Port-mapped requests are not loopback peers, so the controls refuse under `lab:up` (403). The scenarios ran as host processes.
- **Windows only.** The observed kill is exit code `null`, signal `SIGKILL` (Node on Windows, TerminateProcess). Linux was not run.
- **Recovery timing depends on pg-boss heartbeat supervision** (10 s heartbeat, 5 s monitor). The bounds are asserted, not guaranteed under load.
- Lab mode adds one run-locked transaction to every paid purchase (the barrier check). Off, nothing changes.
- `scenario.*` and `worker.process_exited` events are in the run trace by design (docs/05); the export route and replay are M5/M6 and must allowlist them.

## Conductor review, round 2 (2026-11-05)

Two blocking findings were closed on top of this report, in `d4fe33c`:

1. Recovery is now measured from the instant the exit was observed, not from the event row's insert time
   (`apps/worker/src/lab-supervisor.ts`, `ObservedExit.observedAt`). A 350 ms injected recording delay is
   excluded from the measurement, and a test fails if it is not.
2. A kill whose claim committed but whose acknowledgement was lost is now carried out instead of abandoning
   the child (`controlApplied()`). Without it, one transient database error parked a live worker for ever,
   because later passes select only PENDING commands and release and timeout both refuse the barrier.

`pnpm typecheck`, `pnpm build` and `pnpm test:integration` are exit 0 at `d4fe33c` with 104 integration tests
passing, against a disposable PostgreSQL 17. Details: `docs/evidence/m4-integration-d4fe33c.md`.
