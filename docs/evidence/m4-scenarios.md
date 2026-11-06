# M4 scenario evidence — F1 to F4

Headless runs of the four fixed scenarios (docs/07) through the authenticated loopback lab controls ([ADR-051 to ADR-055](../M4_DECISIONS.md)). Each scenario starts the real API (`apps/api/src/main.ts`), the real worker supervisor (`apps/worker/src/main.ts`, which forks its fixed child) and the real buyer CLI (`apps/buyer/src/main.ts purchase`) as separate processes on a fresh database in a disposable PostgreSQL 17 container. Simulated payments only; this is not chain evidence.

- Code revision: `8972eea` (review round 1; earlier runs on `00f1bee` and `75985a5` were also 4/4) on `agent/fulfill402-m4-2254` (base `bbf379d`). Run 2026-11-05, Windows 11, Node 24.19.0 (the repository asks for 24.22.0), pnpm 12.14.0.
- Database: `postgres@sha256:3b0cda93be7c8dba2ed484d19393d93845dc3dafb88973e248ba8e6d99d784e1` on 127.0.0.1:55442, fresh container, throwaway admin password kept outside the repository.
- Command (no browser, no clicks):

```
F402_TEST_ADMIN_URL=postgres://postgres:<throwaway>@127.0.0.1:55442/postgres pnpm lab:scenarios
```

- Result: `Tests 4 passed (4)`, duration 39.81 s, exit 0. The suite is `apps/api/test/integration/scenarios.test.ts`; it also runs in `pnpm test:integration` (without writing files).
- Machine-readable summaries (schema `fulfill402.scenario.v1`, allowlisted, every check `true`, outcome `passed`): [F1](m4-scenario-F1.json), [F2](m4-scenario-F2.json), [F3](m4-scenario-F3.json), [F4 worker restart](m4-scenario-F4-restart-worker.json), [F4 full restart](m4-scenario-F4-full-restart.json). The numbers below are copied from those files.

## F1 — response dropped after committed admission
Steps: arm `POST /api/lab/runs/:run/scenarios/drop-response` (a second arm → 409 `control_already_armed`); `buyer purchase`; wait until the API has recorded the barrier `after_admission_commit_before_http_response`; read the database; release the barrier; release it again; wait for the report; run the buyer again.
- At the barrier, before any response byte: order `QUEUED`, payment `SETTLED`, one outbox row (`admission_committed_before_drop`).
- First release 200, second release 409 `checkpoint_already_released`, recorded once as `scenario.refused`.
- The API logged `lab_response_dropped`; the buyer's fresh purchase returned `recovered: true` (its POST got no response; it recovered by reading the same order).
- A second buyer process recovered the same order. Report SHA-256 `345bffa8…316f` (golden), ETag matches.
- One order, one payment, one simulated settlement, one result; the journal holds one authorization.
- Guards observed before arming: no session 401, buyer bearer on an operator control 401, foreign Origin 403, `text/plain` 400, unknown field 400, 20 KiB body 400, forged Host 400. The built web bundle contains no `/api/lab` path.
- Purchase to completed: 1487 ms.

## F2 — concurrent duplicate submission
Steps: probe every lab mutation route without operator credentials; consume while unarmed (409, recorded); arm `scenarios/duplicate-purchase`; the operator consumes it (202) and again (409, recorded); `buyer purchase --lab-duplicate`.
- Every lab mutation (the four scenario routes, the consume route, a release) refused the buyer bearer without Origin (401) and with Origin (401), and the operator session without Origin (403); no command was created by the probes. The removed buyer claim path is 404.
- The buyer journaled one intent and one authorization and sent that authorization twice at once; both copies reported the same order.
- One order, one payment binding (one distinct nonce and payer), one simulated settlement, one result, one `result.published`; attempts `1:SUCCEEDED`.
- Purchase to completed: 724 ms.

## F3 — worker child killed at `worker_after_claim`
Steps: arm `scenarios/crash-worker` with `{ "checkpoint": "worker_after_claim" }`; `buyer purchase`; the child claims generation 1, records the barrier and parks; the supervisor, seeing that the barrier's persisted owner is its live child, claims the kill (`scenario.applied` `crash_worker`), sends SIGKILL and records the exit (ADR-053).
- Recorded exit (`worker.process_exited`, actor `supervisor`): child PID 38316 (the PID the supervisor reported at `worker_ready`), child sequence 1, generation 1, exit code `null`, signal `SIGKILL`. The PID is gone; the supervisor is alive.
- No result; order `RUNNING`, attempts `1:RUNNING`; payment `SETTLED`.
- A release of the consumed barrier → 409 `checkpoint_already_released`.

## F4 — recovery through the durable queue
**Pass 1, new child (continues F3).** `POST scenarios/restart-recover` → 202; the supervisor forked child sequence 2 (PID 10916). pg-boss failed the dead child's job after heartbeat loss and retried it; the new child claimed generation 2 (generation 1 `ABANDONED`) and published the golden report. One result, one payment, one settlement.
- Kill to published result: **14788 ms** (bound 26000 ms, ADR-054).

**Pass 2, full service restart with retained volumes.** On a fresh lab: F3 again (child PID 33184, exit `null`/`SIGKILL`, no result, payment SETTLED); then the API (PID 46524) and the worker host (PID 35024) are stopped and started again (PIDs 22572 and 28976) on the same database and buyer state directory. The new host's supervision retried the job; generation 2 published the golden report; a new buyer process recovered the same order (`recovered: true`, `COMPLETED`). One order, payment, settlement and result.
- Kill to published result: **12041 ms** (bound 56000 ms).

The full restart here is of host processes (the volumes are the database and the buyer state directory). Compose (`pnpm lab:up`) was not run; under Compose the loopback-only controls refuse port-mapped requests (ADR-052).
