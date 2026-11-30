# M5 integration evidence — revision d7f9712 (review round 1)

Run by the implementer (the implementation environment) on 2026-11-06, from the task branch's worktree. The previous delivery's record is [m5-integration-5dc1c7c.md](m5-integration-5dc1c7c.md).

- Revision: `d7f9712` on `agent/fulfill402-m5-1538` (review round 1 fixes on top of `5dc1c7c`), base: the M4 merge `41dbc44`
- Host: Windows 11, Node **24.19.0** (repository declares 24.22.0), pnpm 12.14.0
- Database: disposable `postgres:17` container (PostgreSQL 17.11) on 127.0.0.1:55434, fresh volume, no retained data

## Commands and results

```
pnpm typecheck                                         exit 0
pnpm build                                             exit 0
pnpm test                                              exit 1  (stops at scripts/lab doctor.test.ts: "Node.js >=24.22.0 <25 is required")
pnpm -r --workspace-concurrency=1 --no-bail run test   exit 1  252 passed, 1 failed (the same doctor check), 7 skipped
pnpm test:integration                                  exit 0  db 44, worker 8, payments 2, api 57 = 111 passed
pnpm test:e2e                                          exit 0  3 passed (Chromium), see m5-ui.md
```

`pnpm test` failing is an environment failure, not a pass. The single failing test asserts the Node version, and this host runs 24.19.0.

## What the round-1 tests cover

- **API** (`test/integration/dashboard.test.ts`, 7 tests, 3 new):
  - An armed F1 response is reported `held` while the real barrier holds it, still `held` 300 ms later, and `dropped` only after the release and the API's recorded drop. The held request itself ends without a response.
  - The purchase instruction: a buyer-only read-only route (operator session 401, none 401, buyer bearer on the lab route 401). A second arm while pending is 409. The buyer's order applies the instruction (APPLIED, one `scenario.applied` correlated to the order). Arming after the order is 409 `order_exists`.
  - Shutdown: an open stream is ended by `streams.closeAll()`; a stream requested while closing is 503; `server.close()` completes within 3 s; the registry is empty.
- **Web unit** (13 tests, 1 new):
  - F1 text for held, released and dropped; held and released never mention loss or recovery.
  - The purchase control's gating.
  - A restarted live source sends `Last-Event-ID` from `fromSeq`.
- **E2E:** the purchase is made through the page. The reconnect is asserted after a failed snapshot read, and every reconnect must carry `Last-Event-ID` = the last applied seq. A red run with the round-0 stream behaviour restored failed as intended.

Not run: Compose / `lab:up`, `lab:scenarios` as a separate command (its scenarios ran inside `test:integration`), Node 24.22, Linux, funded Base Sepolia.
