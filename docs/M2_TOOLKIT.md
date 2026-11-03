# M2 toolkit and command contract

M2 adds one idempotent simulated purchase to the [M1 toolkit](M1_TOOLKIT.md), whose commands, pins and configuration still apply. Decisions are in [M2 decisions](M2_DECISIONS.md); what was run is in [M2 evidence](evidence/m2/README.md).

M2 admits a paid order (`QUEUED`, one outbox row). It does not dispatch the outbox, execute or return a report, run scenarios or contact a facilitator, RPC endpoint or blockchain.

## Commands added or changed at M2

| Command | Behavior |
| --- | --- |
| `pnpm lab:run` | With the lab running, create the one active simulated run as the local operator, or report the run already active, and print its id; never prints a credential (ADR-039) |
| `pnpm lab:buyer purchase --run <id>` | Run the buyer client once in Compose: create or recover the run's one intent, pay it with one journaled simulated authorization and print the outcome (`admitted`, `pending` or `unresolved`); rerunning recovers the same order |
| `pnpm lab:buyer status` | As before, now also reporting simulated admission |

A purchase from start, with Docker: `pnpm lab:init && pnpm lab:up --headless && pnpm lab:run`, then `pnpm lab:buyer purchase --run <id>`. The buyer CLI refuses to run beside the buyer daemon, so use `--headless`.

Buyer exit codes: 0 the command finished (read the printed state), 1 error (including an unresolved outcome it could not read back; rerun the same command), 2 usage (for example a missing `--run`), 4 another buyer holds the buyer lock.

## HTTP routes added at M2

| Method and route | Role | Result |
| --- | --- | --- |
| `POST /api/session` | Bootstrap code | `201` and an `HttpOnly`, `SameSite=Strict` operator cookie; `401` wrong code; `429` after five attempts in a minute |
| `DELETE /api/session` | Operator | `204`, cookie revoked |
| `POST /api/runs` | Operator | `201 {runId, seq}`; `409 {error: "active_run_exists", runId}` |
| `GET /api/runs/:runId` | Operator or buyer | Run summary |
| `POST /api/orders` | Buyer, `Idempotency-Key` | `201` new intent, `200` same key and input, `409 idempotency_conflict` |
| `POST /api/orders/:id/purchase` | Buyer, original input, optional `PAYMENT-SIGNATURE` | `402` with `PAYMENT-REQUIRED`; `202` with the payment and order states (and `PAYMENT-RESPONSE` once settled); `400 payment_policy_rejected`; `409 authorization_bound_elsewhere`; `410 quote_expired` |
| `GET /api/orders/:id` | Buyer (own orders) or operator | Payment and order states; recovers a recorded simulated settlement whose admission was lost |
| `GET /api/orders/:id/result` | Buyer or operator | `202 result_not_ready` (execution arrives in M3) |

The purchase route answers `405` to HEAD, OPTIONS and GET without payment logic. Errors use the docs/05 codes and never echo a submitted value.

## Configuration added at M2

| Variable | Used by | Meaning |
| --- | --- | --- |
| `API_PUBLIC_ORIGIN` | api | The loopback origin buyers and browsers use (Compose: `http://127.0.0.1:${F402_HOST_PORT}`); quotes and the Origin check use it |
| `API_INTERNAL_HOST` | api | The extra Host accepted inside Compose (`api:3000`) |
| `BUYER_API_TOKEN_FILE` | api, buyer | File holding the buyer's bearer credential |
| `OPERATOR_BOOTSTRAP_CODE_FILE` | api | File holding the operator bootstrap code |
| `BUYER_PUBLIC_ORIGIN` | buyer | The canonical origin the buyer's retained quote must name when it reaches the API through another address |
| `BUYER_RUN_ID` | buyer | Run for `purchase` when `--run` is not given |

`PAYMENTS_MODE=base-sepolia` is still refused at startup (ADR-040).

## Workspace additions

| Path | Contents |
| --- | --- |
| `packages/payments` | Fixed quote policy and canonical input hash, the simulated adapter and its journal, and the official SDK adapter and authorization factory (compiled and tested against local stubs) |
| `apps/api/src/purchase.ts`, `routes.ts`, `auth.ts` | Purchase coordination, the M2 routes and local authentication |
| `apps/buyer/src/journal.ts`, `purchase-client.ts` | The private buyer journal and the purchase client |
| `scripts/lab/run.ts`, `scripts/lab/lib/operator.ts` | `pnpm lab:run` |

## Still planned
The outbox dispatcher, worker execution and results, chain reconciliation, scenarios, the dashboard timeline, export and replay, and funded Base Sepolia runs remain later-milestone work.
