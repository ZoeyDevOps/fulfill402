# M5 dashboard evidence — code revision 5dc1c7c

- Branch `agent/fulfill402-m5-1538`, code revision `5dc1c7c` (the commits after it change only documentation and evidence).
- Host: Windows 11, Node **24.19.0** (the repository requires 24.22.0), pnpm 12.14.0, `@playwright/test` 1.64.1, Chrome Headless Shell 156.0.8078.4 (Playwright chromium-headless-shell v1248, downloaded on this host).
- Database: a disposable `postgres:17` container (PostgreSQL 17.11) on 127.0.0.1:55434 with a fresh volume. Each suite creates and drops its own databases.

## What ran

```
F402_TEST_ADMIN_URL=<disposable admin URL> pnpm test:e2e     exit 0, 3 passed, 20.8 s wall (Playwright)
```

`pnpm test:e2e` runs `vite build`, then `playwright test` (Chromium only, one worker, no retries). The suite starts the real API with `LAB_CONTROLS_ENABLED=1`, the real worker supervisor and, for the purchase, the real buyer CLI. The machine-readable summary is [m5/playwright-summary.json](m5/playwright-summary.json) (outcomes, durations and JSON attachments only; it contains no paths or logs).

| Test | Result | Duration |
| --- | --- | --- |
| Operator arms F3, sees the kill, restarts with F4 and watches the recovery to the published result | passed | 18.1 s |
| Non-operators are refused on every control route, the snapshot and the stream | passed | 0.39 s |
| Recorded mode is read only: every control disabled, no API request, narrow layout | passed | 0.21 s |

## The end-to-end run (test 1), as the page showed it
1. Signed out: every card value reads `unknown`; every control reads “Disabled: Sign in as the local operator first.” The operator enters the bootstrap code in the form.
2. Signed in: “Connected; last event N”. F1–F3 are enabled. F4 reads “Disabled: Needs an exited worker child: arm F3 and let the supervisor record the child's exit first.” *Authorizations created* reads “unknown — not reported to the API”, and the worker child reads “unknown — no supervisor observation in this run”. → `01-before-arming.png`
3. F3 is clicked: “F3: accepted by the API.”, and the F3 reason becomes “Armed: waiting for a worker child to park at worker_after_claim.” The buyer CLI purchases; this is the one step outside the page, because the dashboard never holds the buyer credential.
4. The worker card reads “Exited: child #1, signal SIGKILL, at worker_after_claim (generation 1), observed …”. Payment reads “Settled (simulated settlement)”, “Simulated payment — not a blockchain transaction” and “sim_…xxxxxx — simulated receipt ID, not a transaction hash”. The result reads “Not published yet”. F3 is disabled (“The worker child has exited; restart it with F4 first.”) and F4 is enabled. The screenshot is taken once the timeline also shows `worker.process_exited`. → `02-killed-child-exit.png`
5. F4 is triggered **by keyboard** (focus, then Enter): “F4: accepted by the API.” The result pane then shows the golden SHA-256 `345bffa8…316f`, 574 bytes, published by generation 2; the order reads “Completed; result published”; the counters read logical orders 1, authorizations bound 1, credited settlements 1, worker attempts 2, published results 1. → `03-recovered-published-result.png` (the timeline is a scroll area, so the full-page shot shows its first rows only)
6. The timeline holds 20 events, seq 1–20, each exactly once. Opening `worker.process_exited` shows source `supervisor` and the payload checkpoint `worker_after_claim`. → `04-event-inspector.png`
7. **Real reconnect:** the API process is killed. The connection line reads “Reconnecting from event 20 (attempt n)”. The API is restarted on the same database, the line returns to “Connected; last event 20”, and the timeline is still seq 1–20 with no duplicate.
8. No test secret (buyer token, operator code, database password) appears in the page or in any `/api/dashboard` response. No snapshot names `signature`, `authorization`, `payload`, `nonce`, `payer`, `txHash` or `idempotencyKey`. At 1280×800 there is no horizontal overflow; reduced motion was emulated.

Durations (Playwright clock, from the attachment): end to end 18 006 ms; from the kill visible on the page to the published result visible on the page, **15 532 ms** (M4's asserted bound for this path is 26 s).

## Authorized / denied matrix (test 2)

| Route | Buyer bearer | Buyer bearer + local Origin | No credential | Operator + foreign Origin | Operator, no Origin | Operator |
| --- | --- | --- | --- | --- | --- | --- |
| POST …/scenarios/drop-response | 401 | 401 | 401 | 403 | 403 | (202 in test 1 for F3/F4) |
| POST …/scenarios/duplicate-purchase | 401 | 401 | 401 | 403 | 403 | — |
| POST …/scenarios/crash-worker | 401 | 401 | 401 | 403 | 403 | 202 (test 1) |
| POST …/scenarios/restart-recover | 401 | 401 | 401 | 403 | 403 | 202 (test 1) |
| GET /api/runs/:id/events | 401 | — | 401 | 403 | — | 200 |
| GET /api/dashboard | 401 | — | 401 | 403 | — | 200 |

Refused requests created **0** lab commands (counted before and after). The API integration test `dashboard.test.ts` also covers a foreign Host (400), a malformed `Last-Event-ID` or `afterSeq` (400) and an unknown run (404).

## Recorded mode (test 3)
At 390×844 with reduced motion, `/?mode=recorded` reads a trace of the run's 20 events, projected by the same `toDisplayEvent`, from an intercepted `./trace.json`. The page shows “Recorded run — read only” and “Recorded run — read only (20 events)”. All four controls are disabled with “Recorded run — read only. Controls cannot affect live infrastructure.” The timeline has 20 rows. A button's computed `transition-duration` is `0s`, there is no horizontal overflow, and **no `/api` request and no `lab-controls` chunk request** was made. → `05-recorded-mode-narrow.png`

## Not shown or not run
- Screen-reader output was not recorded. `aria-live` regions exist, but no assistive technology was run.
- Only Chromium ran; Firefox and WebKit were not installed or run. Linux and Node 24.22 were not run.
- The F1 and F2 buttons were not driven end to end through the page. Their arming is the M4 route, and their gating is covered by the unit-tested state matrix.
