# M4 integration evidence — revision 8972eea (review round 1)

Run by the implementer (the implementation environment) on 2026-11-05 against code revision `8972eeac23ddaf558404b7dfc900b9400de20b07` on `agent/fulfill402-m4-2254` (base `bbf379d`), after the four blocking review findings. Later commits change documentation and evidence only. The first delivery's record is [m4-integration-00f1bee.md](m4-integration-00f1bee.md).

- Host: Windows 11, Node **24.19.0** (the repository requires 24.22.0), pnpm 12.14.0.
- Database: disposable `postgres@sha256:3b0cda93be7c8dba2ed484d19393d93845dc3dafb88973e248ba8e6d99d784e1` on 127.0.0.1:55442 (container `f402-m4-pg`), via `F402_TEST_ADMIN_URL`; throwaway admin password kept outside the repository.

| Command                                                | Exit  | Result                                                                                                                  |
| ------------------------------------------------------ | ----- | ----------------------------------------------------------------------------------------------------------------------- |
| `pnpm typecheck`                                       | 0     | every workspace                                                                                                         |
| `pnpm build`                                           | 0     | typecheck plus web build                                                                                                |
| `pnpm test`                                            | **1** | stops at `scripts/lab` `doctor.test.ts`: `fail node Node.js >=24.22.0 <25 is required`. Environment failure, not a pass |
| `pnpm -r --workspace-concurrency=1 --no-bail run test` | **1** | 244 passed, 1 failed (that doctor test), 7 skipped (platform skips)                                                     |
| `pnpm test:integration`                                | 0     | db 44 (39 + 5 new in `lab.test.ts`), worker 6 (3 + 3 new in `lab-supervisor.test.ts`), payments 2, api 50 = 102 passed  |
| `pnpm lab:scenarios`                                   | 0     | 4 passed in 39.81 s; rewrote the five `m4-scenario-*.json` summaries ([m4-scenarios.md](m4-scenarios.md))               |

New regression tests (real PostgreSQL 17; the worker ones with real child processes):

- `apps/worker/test/integration/lab-supervisor.test.ts`: a retained barrier owned by another child does not kill the current child and is retired with its command cancelled (`barrier_obsolete` ×2) and the control re-armable; startup retires retained barriers; an exit whose record fails (injected write failure) is kept, blocks the pending restart, is recorded by the next pass exactly once, and only then is the restart applied.
- `packages/db/test/integration/lab.test.ts`: a spent drop cannot be re-armed (`checkpoint_already_used`); a timed-out or operator-released worker barrier cancels its crash command (`barrier_timeout`, `barrier_released`) and the control can be armed again; a used checkpoint key cancels the command instead of stranding it; a barrier claimed for a kill refuses release (`checkpoint_claimed_by_kill`) and its exit is recorded once.
- F2 (`scenarios.test.ts`): the buyer bearer (with or without Origin) and the operator session without Origin are refused on every lab mutation route; the old buyer claim path is 404.

These tests use the new functions (`claimKill`, `recordExit`, `retireObsoleteBarriers`, `LabSupervisor`), so they cannot run against the previous revision; the reviewer's probes are the failing reproduction. Not run: Docker Compose / `pnpm lab:up`, Playwright, Linux or Node 24.22, funded Base Sepolia.
