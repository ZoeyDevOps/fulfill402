# M4 integration evidence — revision 00f1bee

Run by the implementer (the implementation environment) on 2026-11-05 against code revision `00f1bee3f393aee041c98fab7686acdf525b911a` on `agent/fulfill402-m4-2254` (base `bbf379d`). Later commits on the branch change documentation and evidence only.

- Host: Windows 11, Node **24.19.0** (the repository requires 24.22.0), pnpm 12.14.0.
- Database: disposable `postgres@sha256:3b0cda93be7c8dba2ed484d19393d93845dc3dafb88973e248ba8e6d99d784e1` on 127.0.0.1:55442 (container `f402-m4-pg`, fresh, no retained data), via `F402_TEST_ADMIN_URL`; throwaway admin password kept outside the repository.

| Command                                                | Exit  | Result                                                                                                                                                                       |
| ------------------------------------------------------ | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm typecheck`                                       | 0     | every workspace                                                                                                                                                              |
| `pnpm build`                                           | 0     | typecheck plus web build                                                                                                                                                     |
| `pnpm test`                                            | **1** | stops at `scripts/lab` `doctor.test.ts` "runs end to end…": `lab:doctor` reports `fail node Node.js >=24.22.0 <25 is required` on this host. Environment failure, not a pass |
| `pnpm -r --workspace-concurrency=1 --no-bail run test` | **1** | 244 passed, 1 failed (that doctor test), 7 skipped (platform skips): 33, 25 + 1 failed + 3 skipped, 5, 47, 5, 6, 61, 7, 55 + 4 skipped                                       |
| `pnpm test:integration`                                | 0     | db 39, worker 3, payments 2, api 50 (M3b's 46 plus the 4 M4 scenarios) = 94 passed; api 104.78 s                                                                             |
| `pnpm lab:scenarios`                                   | 0     | 4 passed in 38.39 s; wrote the five `m4-scenario-*.json` summaries ([m4-scenarios.md](m4-scenarios.md))                                                                      |

Not run: Docker Compose / `pnpm lab:up`, Playwright, Linux or Node 24.22, funded Base Sepolia. No test was weakened; updated assertions are only the milestone literal (`M3b` → `M4`) in three unit tests.
