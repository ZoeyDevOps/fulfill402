# M5 dashboard evidence — code revision d7f9712 (review round 1)

- Branch `agent/fulfill402-m5-1538`, code revision `d7f9712` (review round 1 fixes on top of `5dc1c7c`; the commits after it change only documentation and evidence).
- Host: Windows 11, Node **24.19.0** (the repository requires 24.22.0), pnpm 12.14.0, `@playwright/test` 1.64.1, Chrome Headless Shell 156.0.8078.4 (Playwright chromium-headless-shell v1248, downloaded on this host).
- Database: a disposable `postgres:17` container (PostgreSQL 17.11) on 127.0.0.1:55434 with a fresh volume. Each suite creates and drops its own databases.

## What ran

```
F402_TEST_ADMIN_URL=<disposable admin URL> pnpm test:e2e     exit 0, 3 passed, 23.3 s wall (Playwright)
```

`pnpm test:e2e` runs `vite build`, then `playwright test` (Chromium only, one worker, no retries). The suite starts four long-running local services on real processes:
- the API with `LAB_CONTROLS_ENABLED=1`;
- the worker supervisor;
- the local buyer, `buyer follow --run <id>`, which purchases only when the page instructs it.

The machine-readable summary is [m5/playwright-summary.json](m5/playwright-summary.json): outcomes, durations and JSON attachments only, with no paths or logs.

| Test | Result | Duration |
| --- | --- | --- |
| Operator arms F3, sees the kill, restarts with F4 and watches the recovery to the published result | passed | 20.0 s |
| Non-operators are refused on every control route, the snapshot and the stream | passed | 0.52 s |
| Recorded mode is read only: every control disabled, no API request, narrow layout | passed | 0.24 s |

## The end-to-end run (test 1), driven through the page
1. **Signed out:** every card value reads `unknown`, and every control reads “Disabled: Sign in as the local operator first.” The operator enters the bootstrap code in the form.
2. **Signed in:** the connection line reads “Connected; last event N”. *Start the sample purchase* and F3 are asserted enabled. F4 reads “Disabled: Needs an exited worker child: arm F3 and let the supervisor record the child's exit first.” *Authorizations created* reads “unknown — not reported to the API”. → `01-before-arming.png`
3. **F3 armed:** F3 is clicked; the page shows “F3: accepted by the API.” and “Armed: waiting for a worker child to park at worker_after_claim.”
4. **Purchase through the page:** *Start the sample purchase* is clicked (“BUY: accepted by the API.”). The local buyer reads the instruction through its read-only route and makes the run's one journaled purchase. Its log records `buyer_purchase_finished` with state `admitted`. The control then reads “This run already has its order; the buyer recovers it instead of buying again.”
5. **The kill is visible:** the worker card reads “Exited: child #1, signal SIGKILL, at worker_after_claim (generation 1), observed …”.
   - The payment card reads “Settled (simulated settlement)” and “Simulated payment — not a blockchain transaction”, with a `sim_…` simulated receipt ID that is not a transaction hash.
   - The result pane reads “Not published yet”.
   - F3 is disabled; F4 is enabled.
   - → `02-killed-child-exit.png`
6. **F4 by keyboard** (focus, then Enter):
   - The result pane shows the golden SHA-256 (`345bffa8…316f`), 574 bytes, published by generation 2.
   - The order card reads “Completed; result published”.
   - The counters read: logical orders 1, authorizations bound 1, credited settlements 1, published results 1.
   - → `03-recovered-published-result.png`. The timeline is a scroll area, so the full-page shot shows only its first rows.
7. **Timeline and inspector:** the timeline holds 22 events, seq 1–22, each exactly once. They include `scenario.armed` and `scenario.applied` for the purchase instruction. Opening `worker.process_exited` shows source `supervisor` and checkpoint `worker_after_claim`. → `04-event-inspector.png`
8. **Real reconnect through a failed snapshot read:**
   - The API process is killed. The connection line reads “Reconnecting from event 22 (attempt n)”.
   - The test waits until the page reports that the committed state could not be read, then checks that the line still reads “Reconnecting from event 22”.
   - The API is restarted on the same database, and the page returns to “Connected; last event 22”. The timeline is unchanged (seq 1–22).
   - Of the three stream requests the page made, the first had no `Last-Event-ID`, and **both reconnects sent `Last-Event-ID: 22`**.
   - With the round-0 behaviour restored on purpose (stream keyed to each snapshot's run, restarting from 0), this test fails: the page showed “No event stream: no run to follow” during the outage.
9. **Leak and layout checks:**
   - No test secret (buyer token, operator code, database password) appears in the page or in any `/api/dashboard` response.
   - No snapshot names `signature`, `authorization`, `payload`, `nonce`, `payer`, `txHash` or `idempotencyKey`.
   - At 1280×800 there is no horizontal overflow; reduced motion was emulated.

Durations (Playwright clock, from the attachment): end to end, 19 933 ms. From the kill visible on the page to the published result visible on the page, **14 856 ms**; the timer now starts after the exit is visible. M4's asserted bound for this path is 26 s.

## Authorized / denied matrix (test 2)

| Route | Buyer bearer | Buyer bearer + local Origin | No credential | Operator + foreign Origin | Operator, no Origin | Operator |
| --- | --- | --- | --- | --- | --- | --- |
| POST …/commands/purchase | 401 | 401 | 401 | 403 | 403 | 202 (test 1) |
| POST …/scenarios/drop-response | 401 | 401 | 401 | 403 | 403 | — |
| POST …/scenarios/duplicate-purchase | 401 | 401 | 401 | 403 | 403 | — |
| POST …/scenarios/crash-worker | 401 | 401 | 401 | 403 | 403 | 202 (test 1) |
| POST …/scenarios/restart-recover | 401 | 401 | 401 | 403 | 403 | 202 (test 1) |
| GET /api/runs/:id/events | 401 | — | 401 | 403 | — | 200 |
| GET /api/dashboard | 401 | — | 401 | 403 | — | 200 |
| GET /api/runs/:id/buyer-instruction | **200** (its only reader) | — | 401 | — | — | 401 (operator session) |

Refused requests created **0** lab commands (counted before and after). The API integration test `dashboard.test.ts` also covers:
- a foreign Host (400);
- a malformed `Last-Event-ID` or `afterSeq` (400) and an unknown run (404);
- a held F1 response, which stays `held` until the API records the drop;
- arming the purchase twice (409) and arming it after an order exists (409 `order_exists`);
- a shutdown with an open stream.

## Recorded mode (test 3)
At 390×844, with reduced motion emulated, `/?mode=recorded` reads the run's 22 events from an intercepted `./trace.json`, projected by the same `toDisplayEvent`. The page shows “Recorded run — read only” and “Recorded run — read only (22 events)”, and the timeline has 22 rows. F1–F4 are asserted disabled with “Recorded run — read only. Controls cannot affect live infrastructure.” The purchase control follows the same recorded-mode rule; that is unit-tested, not asserted in this browser test. A button's computed `transition-duration` is `0s`, and there is no horizontal overflow. The page made **no `/api` request and no `lab-controls` chunk request**. → `05-recorded-mode-narrow.png`

## Not shown or not run
- No assistive technology was run, so there is no screen-reader recording; the `aria-live` regions exist.
- Only Chromium ran; Firefox and WebKit were not installed or run. Linux and Node 24.22 were not run.
- F1 and F2 were not driven end to end through the page. Their gating is unit-tested. F1's held → released → dropped reporting is covered by the API integration test against the real barrier.
