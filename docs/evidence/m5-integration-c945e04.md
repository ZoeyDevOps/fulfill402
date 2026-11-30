# M5 integration evidence — revision c945e04

Independent execution by the conductor (the conductor) after closing the round-2 review findings. Written
2026-11-06.

- Revision: `c945e04c91c4ba8376e7070c74c4af25f1a4dba5` on `agent/fulfill402-m5-1538`, on top of `f707b38` (round 1) and the M4 merge `41dbc44`
- Host: Windows 11, Node **24.19.0** (the repository declares 24.22.0), pnpm 12.14.0
- Database: disposable PostgreSQL 17 container on 127.0.0.1:55433, fresh volume per suite

## The five blocking entries, and what closed them

**1. F2 was not wired to the page (Gate).** Arming `duplicate_purchase` only wrote the command; the buyer made
an ordinary purchase and the instruction sat PENDING, so the required UI-triggered scenario never ran.
`pendingBuyerInstruction()` now returns the instruction for either command with a `duplicate` flag, and the
buyer passes it through, so the same journaled authorization is submitted twice at once.

**2. The buyer's instruction could be lost for ever (P2, both axes).** The follower marked an instruction
handled in memory before submitting, never retried, and the API consumed it at unpaid intent creation — so an
outage between the order and the payment erased it, re-arming was refused as `order_exists`, and BUY was
disabled because the order existed. Now: the follower retries (bounded at 5) with no local "handled" set, the
API consumes only at a terminal purchase, and only the instruction the buyer names on its own request
(`x-lab-instruction`), so an ordinary purchase cannot eat an armed F2 command.

**3. A disconnect during the run lookup leaked a polling loop (P2).** Cleanup is registered before the first
`await`, and `res.destroyed` is checked before delivery. The test is a barrier, not a timer: the run lookup is
held until after the synthetic close, and the socket stays alive so no later real close can mask the ordering.

**4. "payment requested (402)" was invented state (Gate).** Intent creation answers 201 and issues no
challenge. The card now reads "Intent created; awaiting payment", the contract in `docs/09` says why, and a
unit test asserts the string contains neither `402` nor "requested".

## Red-green: each fix fails without it

| Fix reverted                                  | Test                       | Result                                         |
| --------------------------------------------- | -------------------------- | ---------------------------------------------- |
| `duplicate` passthrough in the buyer follower | `f2.spec.ts`               | `Expected: 2, Received: 1` — fails             |
| close registered before the lookup            | `dashboard-stream.test.ts` | `expected 1 to be +0` (registry entry) — fails |
| terminal-only, named consumption              | `instruction.test.ts`      | consumes the wrong instruction — fails         |

The third of these was reviewed by the independent reviewer after three of my own probes passed against a _broken_ test: the
handler is mounted at `/runs/:runId/events`, and my earlier probe requested `/api/runs/...`, so it 404'd and
never reached the handler. the independent reviewer's verdict was that the defect is a genuine leak (the polling catch does not
unregister; it ends the response and relies on a later close, which need not repeat). the implementation environment was out of session
quota for the consultation.

## Commands and results

```
pnpm typecheck          exit 0
pnpm build              exit 0
pnpm test:integration   exit 0
pnpm test:e2e           exit 0 — 4 passed
```

`pnpm test:integration`: **114 passed, 0 failed** — db 45, worker 8, payments 2, api 59.
`pnpm test:e2e`: the F3/F4 kill-and-recover run, the denied matrix, recorded-mode read-only at 390x844, and the
new F2 run (copies 2, same order, one payment, one settlement, one report, one execution attempt).

## What this does not establish

Funded Base Sepolia settlement, Docker Compose, and a Node 24.22 run are still unverified. The e2e numbers are
this host's, not a latency claim.
