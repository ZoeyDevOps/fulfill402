# M4 integration evidence — revision d4fe33c

Independent execution by the conductor (the conductor) after closing both round-2 review findings. Written
2026-11-05 23:20 CET.

- Revision: `d4fe33c` on `agent/fulfill402-m4-2254`, on top of `0492f08` (round 1 fixes) and the M3 merge `bbf379d`
- Host: Windows 11, Node **24.19.0** (repository declares 24.22.0), pnpm 12.14.0
- Database: disposable PostgreSQL 17 container on 127.0.0.1:55433, fresh volume, no retained data

## The two round-2 findings, and what closed them

**1. Recovery was measured from the row timestamp, not from the observed exit (Gate).**
`recordExit` let the event row default to its insert time, and the F4 assertions subtracted that from the
published result. A slow or retried insert therefore shortened the measured recovery and could let a scenario
pass a bound it exceeded. The supervisor now stamps `observedAt` the instant `exited` resolves — before any
database work — carries it on `ObservedExit`, persists it in the event payload, and both F4 passes measure
from it.

Red-green: with the supervisor change reverted, `records the instant the exit was observed, not when the row
was written` fails; restored, all 5 supervisor tests pass. The test injects a 350 ms recording delay and
requires `occurred_at - observedAt >= 300 ms`, so a revert cannot hide behind a fast insert.

**2. A committed kill with a lost acknowledgement parked the child for ever (P2).**
`claimKill` commits state APPLIED, then the caller's `await` rejects → no SIGKILL. Later passes select only
PENDING commands, and both operator release and the timeout refusal answer `checkpoint_claimed_by_kill`, so the
barrier was never released and the child never died: a transient database or network blip permanently wedged a
live worker. The supervisor now treats a claim error as inconclusive and asks the command: `controlApplied()`
is true exactly when the claim committed, and in that case the kill proceeds and the exit is recorded.

Red-green: the injected claim commits and then throws, as a dropped connection does. Reverted, the test fails
on `expect(claims).toBe(1)` — the assertion exists so the test cannot pass by ignoring the injected claim.

## Commands and results

```
pnpm typecheck          exit 0
pnpm build              exit 0
pnpm test:integration   exit 0
```

`pnpm test:integration` at this revision: **104 passed, 0 failed** — db 44, worker 8, payments 2, api 50,
including the F1–F4 scenario suite and the T-matrix. `pnpm test` was not re-run this pass; its single
pre-existing failure is environmental: `scripts/lab` `doctor.test.ts` requires Node >=24.22.0 <25 and this host
has 24.19.0.

## What this does not establish

The scenarios are proven with real processes and a real PostgreSQL, but with the deterministic simulated
payment boundary, not funded Base Sepolia settlement. Docker Compose, Playwright and a Node 24.22 run remain
unverified. The four scenarios were exercised by the suite; their wall-clock recovery numbers on this host are
not a production latency claim.
