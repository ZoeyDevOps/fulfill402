# 14 — Phase 0 design review

## Review boundary
This is a self-review of the written specification. It is not an independent audit, compiled implementation review, funded transaction, or passing test suite.

The scope is complete enough to begin M0. The implementation is not launch-ready.

## Issues resolved in the design

| Risk found in the seed | Resolution |
| --- | --- |
| Timeline implied order creation after payment | Durable order intent exists before 402; paid admission is a later event |
| Valid authorization confused with completed payment | Separate verify, settle, confirm, unresolved states |
| Middleware ordering assumed | Explicit M0 proof and controlled core/facilitator lifecycle |
| Lost response could trigger another payment | Private durable buyer journal and no automatic fresh authorization |
| Changed idempotency key could reuse payment | Unique signed authorization identity across retained orders |
| Transfer can settle before DB persistence | Pre-dispatch binding and bounded chain reconciliation |
| Paid order could be lost before queue send | Transactional admission outbox |
| Duplicate queue messages could over-publish | Attempt generation fencing and unique canonical result |
| Worker failure could be only a UI animation | Fixed supervisor terminates an actual child process |
| Restart button could require privileged host control | Fixed child restart; full service restart is an explicit CLI exercise |
| BIGSERIAL event cursors could skip late commits | Short per-run serialized transactions allocate event cursors |
| Simulation could lose receipts on restart | Separate persisted simulated-settlement journal |
| Public demo could expose payment/fault controls | Separate static replay build without live endpoints |
| Owner-only contribution claim relied on merging | Owner-authored squash integration from task branches; author/committer/trailer verification |
| “One chain” scope could expand through local EVM tooling | Simulated default plus Base Sepolia only; no second EVM chain |

## Remaining gates

| Gate | Milestone | Evidence needed |
| --- | --- | --- |
| Exact versions and SDK APIs | M0 | Installed compatibility record and compiled spike |
| pg-boss timing/attempt behavior | M0 | Real Postgres process-death test |
| Quote and signed-payload integration | M0/M2 | Actual SDK challenge and authorization |
| Lost-hash settlement reconciliation | M3/M6 | Actual chain logs/receipt and injected DB failure |
| Event commit ordering | M1/M5 | Delayed-transaction and reconnect test |
| Supervisor reliability | M4 | Actual exit and restarted child evidence |
| Export secrecy | M5/M6 | Seeded-secret tests and artifact inspection |
| Fresh-clone launch | M7 | Clean-environment run and checklist |
| Git attribution | Owner release | Actual author/email/trailer inspection |

## Risk priorities
P0: incorrect payment state, repeated authorization on ambiguity, authorization reuse across orders, missing paid admission, stale-result publication, leaked credentials.

P1: queue recovery delay, event-stream gaps, inconsistent simulation labels, broken fresh-clone instructions, unsupported package combination.

P2: visual polish, optional extra replay views, richer diagrams.

## Verdict
Proceed with M0. Keep the immutable scope. All runtime and release claims remain gated by measured evidence. No routine implementation choice requires regenerating the architecture package.

