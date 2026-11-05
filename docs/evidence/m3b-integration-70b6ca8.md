# M3b integration evidence, review round 1: revision 70b6ca8

Tested code revision: `70b6ca8` on `agent/fulfill402-m3b-1734`. History since the first delivery:
- `c8ca49a` fixes the three blocking findings.
- `70b6ca8` changes only `apps/api/test/integration/reconciliation.test.ts`, fixing a race in the D1 tests.

The commit that adds this file changes documentation only. The first delivery's record is [m3b-integration.md](m3b-integration.md) (`e298cbf`).

Environment: Windows 11 Pro 10.0.26200, Node **v24.19.0** (the repository requires 24.22.0), pnpm 12.14.0. PostgreSQL 17 ran in a disposable container started for this round (`docker run --rm postgres:17`, image `postgres@sha256:3b0cda93be7c8dba2ed484d19393d93845dc3dafb88973e248ba8e6d99d784e1`) on 127.0.0.1:55433, passed in as `F402_TEST_ADMIN_URL`. Its password was generated per run and is not recorded. The captured integration and verbose logs contain no `password` or `postgres://` string (`grep -c` returned 0 for each).

## Commands and results
| Command | Revision | Exit | Result |
| --- | --- | --- | --- |
| `pnpm typecheck` | `c8ca49a`, then again after the `70b6ca8` test change | 0, 0 | 11 workspace projects |
| `pnpm build` | `c8ca49a` (`70b6ca8` changes no built file) | 0 | |
| `pnpm test` | `c8ca49a` (`70b6ca8` changes no unit test or source) | **1** | Environment failure: `scripts/lab` `doctor.test.ts` fails because `lab:doctor` reports `Node.js >=24.22.0 <25 is required (see .node-version)`. Not counted as a pass; not changed |
| `pnpm --recursive --no-bail --workspace-concurrency=1 run test` | `c8ca49a` | 1 | 237 passed, 1 failed (the doctor test), 7 skipped (platform skips) |
| `pnpm test:integration` | `c8ca49a` | 0 | db 39, worker 3, payments 2, api 46: 90 passed |
| `pnpm test:integration` | `70b6ca8` | 0 | db 39, worker 3, payments 2, api 46: **90 passed** |
| `vitest run --reporter=verbose` on `reconciliation.test.ts` and `restart.test.ts` (apps/api) | `70b6ca8` | 0 | 9 passed |
| `vitest run --reporter=verbose test/unit/chain-evidence.test.ts` (packages/payments) | `c8ca49a` | 0 | 5 passed |
| `vitest run test/integration/reconciliation.test.ts -t "D1"`, three times | `70b6ca8` | 0, 0, 0 | 2 passed each time |

## `pnpm test:integration` on `70b6ca8` (verbatim, ANSI stripped)
```
 Test Files  5 passed (5)
      Tests  39 passed (39)
 Test Files  1 passed (1)
      Tests  3 passed (3)
 Test Files  1 passed (1)
      Tests  2 passed (2)
 Test Files  5 passed (5)
      Tests  46 passed (46)
   Duration  68.97s (tests 98%, import 2%)
```

## Named results (verbose reporter, verbatim, lines cut at 200 characters)
```
✓ test/integration/reconciliation.test.ts > M3b settlement reconciliation over bounded RPC reads > D1: the startup pass admits a lost-hash payment from bounded, retried RPC reads; a periodic pass ad
✓ test/integration/reconciliation.test.ts > M3b settlement reconciliation over bounded RPC reads > D2: evidence found before a scan ran out of reads survives the pause and settles the resumed pass 4
✓ test/integration/reconciliation.test.ts > M3b settlement reconciliation over bounded RPC reads > D2: a resumed scan with the same chain but no persisted candidate concludes nonce_used_without_matc
✓ test/integration/reconciliation.test.ts > M3b settlement reconciliation over bounded RPC reads > T18: an unreadable node, a used nonce alone, an expired unused authorization or a mismatched transf
✓ test/integration/reconciliation.test.ts > M3b settlement reconciliation over bounded RPC reads > D3: twenty permanently unresolved payments ahead of a settled-but-unadmitted one cannot starve it 9
✓ test/integration/reconciliation.test.ts > M3b settlement reconciliation over bounded RPC reads > D3: twenty payments whose admission keeps failing are backed off and cannot starve a recoverable on
✓ test/integration/reconciliation.test.ts > T20/D8: upgrading a populated M2 database > keeps every order, payment, event and trace, reports a compatible schema, and runs M3b recovery on the retaine
✓ test/integration/reconciliation.test.ts > D1: the API process reconciles through its configured chain reader > admits a lost-hash payment in the process's startup pass and a later one in a periodi
✓ test/integration/restart.test.ts > T11/D7: restarting the API, worker and buyer processes with retained volumes > preserves the order, buyer journal, payment and stored result, and recovers a lost
Tests  9 passed (9)
✓ test/unit/chain-evidence.test.ts > the configured RPC endpoint > accepts an http(s) URL and refuses anything else without repeating it 1ms
✓ test/unit/chain-evidence.test.ts > chain evidence identifiers and the RPC reader > uses the EIP-3009 and ERC-20 identifiers viem derives 0ms
✓ test/unit/chain-evidence.test.ts > chain evidence identifiers and the RPC reader > retries a failed read with capped backoff, then fails without naming the endpoint 11ms
✓ test/unit/chain-evidence.test.ts > receipt identity > confirms a receipt whose logs belong to its own transaction and block 1ms
✓ test/unit/chain-evidence.test.ts > receipt identity > keeps a receipt unresolved when its logs name another transaction or block 1ms
Tests  5 passed (5)
```

## Regressions run on the unfixed code first (base `3d37e98` plus only the new test)
- Finding 2. The test "D3: twenty payments whose admission keeps failing are backed off and cannot starve a recoverable one" failed: `AssertionError: expected [ [ …(2) ], [ …(2) ], [ …(2) ], …(17) ] to deeply equal [ [ …(2) ] ]`. The second pass returned the same twenty payments instead of the recoverable one.
- Finding 3. The test "receipt identity > keeps a receipt unresolved when its logs name another transaction or block" failed: `AssertionError: expected { state: 'confirmed', …(2) } to match object { state: 'unresolved', …(1) }`.
- Finding 1. The test is new because the entry point is new. It first failed on a test race: the schedule row is written just after the admission commits, and the test checked between the two (`checks: null`). It now waits for the recorded outcome.

## A race found and fixed in the tests (`70b6ca8`)
On `c8ca49a`, one verbose rerun failed "D1: the API process reconciles through its configured chain reader…" with `expected 1 to be greater than 1`, at the assertion that the later payment is admitted after its first check.
- The startup pass examines both payments in turn.
- The test added the second transfer once the first payment was admitted.
- So the startup pass could still reach the second payment after that transfer existed.

Both D1 tests now wait for the startup pass to record the second payment as `settlement_not_observed`, then require admission at a later check. No product code changed.

## Not run
Docker Compose / `pnpm lab:up`, Playwright, Linux, Node 24.22, and live or funded Base Sepolia. The RPC endpoint in every chain test is a local HTTP JSON-RPC server with deterministic answers. It exercises the production reader, the reconciler and the API entry point; it is not evidence of a testnet transfer.
