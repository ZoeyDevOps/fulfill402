# M3b integration evidence — revision e298cbf

Tested revision: `e298cbf` on `agent/fulfill402-m3b-1734` (base `main` at `da10d7f`, M3a merged). Every command below ran against that committed tree. The only later commit adds this file and the evidence link fix; it changes no code or test.

Environment: Windows 11 Pro 10.0.26200, Node **v24.19.0** (the repository requires 24.22.0), pnpm 12.14.0. PostgreSQL 17 ran in a disposable container started for this run (`docker run --rm postgres:17`, image `postgres@sha256:3b0cda93be7c8dba2ed484d19393d93845dc3dafb88973e248ba8e6d99d784e1`) on 127.0.0.1:55433, passed in as `F402_TEST_ADMIN_URL`. Its password was generated per run and is not recorded. The captured logs contain no `password` or `postgres://` string (`grep -c` returned 0).

## Commands and results
| Command | Exit | Result |
| --- | --- | --- |
| `pnpm typecheck` | 0 | 11 workspace projects |
| `pnpm build` | 0 | |
| `pnpm test` | **1** | Environment failure. `scripts/lab` `doctor.test.ts` "runs end to end in this environment and exits non-zero on any failure" fails because `lab:doctor` reports `Node.js >=24.22.0 <25 is required (see .node-version)`. It is not counted as a pass and the test was not changed. |
| `pnpm --recursive --no-bail --workspace-concurrency=1 run test` | 1 | 234 passed, 1 failed (the doctor test above), 7 skipped (platform skips) |
| `pnpm test:integration` | 0 | db 39, worker 3, payments 2, api 44: **88 passed** |
| `vitest run --reporter=verbose test/integration/reconciliation.test.ts test/integration/restart.test.ts` (apps/api) | 0 | 7 passed |

## `pnpm test:integration` summary (verbatim, ANSI stripped)
```
 Test Files  5 passed (5)
      Tests  39 passed (39)
 Test Files  1 passed (1)
      Tests  3 passed (3)
 Test Files  1 passed (1)
      Tests  2 passed (2)
 Test Files  5 passed (5)
      Tests  44 passed (44)
   Duration  59.73s (tests 97%, import 3%)
```

## New M3b tests (verbose reporter, verbatim, lines cut at 230 characters)
```
 ✓ test/integration/reconciliation.test.ts > M3b settlement reconciliation over bounded RPC reads > D1: the startup pass admits a lost-hash payment from bounded, retried RPC reads; a periodic pass admits one confirmed later 689m
 ✓ test/integration/reconciliation.test.ts > M3b settlement reconciliation over bounded RPC reads > D2: evidence found before a scan ran out of reads survives the pause and settles the resumed pass 507ms
 ✓ test/integration/reconciliation.test.ts > M3b settlement reconciliation over bounded RPC reads > D2: a resumed scan with the same chain but no persisted candidate concludes nonce_used_without_matching_transfer 158ms
 ✓ test/integration/reconciliation.test.ts > M3b settlement reconciliation over bounded RPC reads > T18: an unreadable node, a used nonce alone, an expired unused authorization or a mismatched transfer leaves the payment UNRESOL
 ✓ test/integration/reconciliation.test.ts > M3b settlement reconciliation over bounded RPC reads > D3: twenty permanently unresolved payments ahead of a settled-but-unadmitted one cannot starve it 1194ms
 ✓ test/integration/reconciliation.test.ts > T20/D8: upgrading a populated M2 database > keeps every order, payment, event and trace, reports a compatible schema, and runs M3b recovery on the retained rows 1744ms
 ✓ test/integration/restart.test.ts > T11/D7: restarting the API, worker and buyer processes with retained volumes > preserves the order, buyer journal, payment and stored result, and recovers a lost admission in the new API pro
 Test Files  2 passed (2)
      Tests  7 passed (7)
```

## Not run
Docker Compose / `pnpm lab:up`, Playwright, Linux, Node 24.22, and live or funded Base Sepolia. In the chain tests the RPC endpoint is a local HTTP JSON-RPC server with deterministic answers, read through the production `createRpcChainReader`. It exercises the reader and the reconciler; it is not evidence of a testnet transfer.

## Observed before the buyer fix (same suite, working tree before `e298cbf`)
The T11 test's second buyer process printed the recovered result (`"recovered":true`, `"executionState":"COMPLETED"`). It then exited `3221226505` (`0xC0000409`) with `Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), file src\win\async.c, line 94`. This was observed in two consecutive runs. After replacing `process.exit(code)` with `process.exitCode = code` in `apps/buyer/src/main.ts`, the test passes.
