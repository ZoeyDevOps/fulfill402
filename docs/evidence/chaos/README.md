# Chaos ledger

Measured evidence for the recovery claim: the fixed scenarios run N times against the real processes, with the
outcome counted in SQL rather than described in prose. Payments are simulated (ADR-070); this is not chain
evidence and no on-chain settlement is involved.

## Method

Each iteration gets a fresh database from `createMigratedTestDatabase()` (a disposable PostgreSQL 17 server named
by `F402_TEST_ADMIN_URL`) and its own API, worker supervisor with its fixed child, and buyer process — the same
entrypoints and the same authenticated loopback lab controls the F1-F4 suite uses
(`apps/api/test/integration/scenarios.test.ts`). Iterations run one after another; a failed iteration stops the run so the ledger never claims
more runs than it completed.

- `f3f4` arms `crash-worker` at `worker_after_claim`, buys, waits for the recorded `worker.process_exited`, then
  arms `restart-recover`: the supervisor forks a new child, pg-boss retries the job after heartbeat loss, the new
  child claims the next generation and publishes. This is F3 followed by F4 on one lab (ADR-053, ADR-054).
  `f3` and `f4` are not separate modes: a kill with no recovery leaves no result to measure, and a recovery with no
  kill measures nothing.
- `f2` arms `duplicate-purchase`, the operator consumes it once, and the buyer sends one journaled authorization
  twice concurrently (ADR-055).
- `f1` arms `drop-response`: the API commits the admission, drops the HTTP response, and the operator releases the
  barrier; the buyer recovers by reading the same order.

## The nine fields

| Field                   | How it is measured                                                                                                                      |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `runId`                 | the run the lab created for this iteration                                                                                              |
| `admittedToPublishedMs` | database clock: `app.orders.created_at` to `app.results.created_at`                                                                     |
| `attempts`              | `app.job_attempts`, `generation:state` per row, ordered by generation                                                                   |
| `generation`            | the published result row's generation                                                                                                   |
| `orderIdStable`         | one distinct order id for the run, equal to the id the buyer reported. A second order, or a result on a different order, makes it false |
| `orders`                | `count(*)` over `app.orders` for the run — must be 1                                                                                    |
| `settlements`           | `count(*)` over `app.simulated_settlements` — must be 1                                                                                 |
| `results`               | `count(*)` over `app.results` — must be 1                                                                                               |
| `sha256`                | `app.results.sha256` — must be the bundled golden fixture                                                                               |

The JSON document is validated by `assertSafePayload` in evidence mode, with only the run identifiers, the tested
revision and the golden hash allowed as public values, and it must not contain a lab secret.

## The guard

The harness exits non-zero and writes `outcome: "failed"` when any iteration shows more than one order, more than
one credited settlement, more than one published result, a changed order id, or a hash other than the golden
fixture. `pnpm lab:chaos -- --selftest` runs that guard over synthetic iterations without a database: the honest
one must be accepted and the two-order and drifted ones refused. Removing a guard condition makes the selftest
report the two-order case as accepted, which is how the guard is proved to bite.

## Reproducing

```bash
pnpm build      # the API serves the built dashboard
F402_TEST_ADMIN_URL=postgres://<admin>:<password>@127.0.0.1:<port>/postgres pnpm lab:chaos -- --runs 3 --scenario f3f4
F402_TEST_ADMIN_URL=postgres://<admin>:<password>@127.0.0.1:<port>/postgres pnpm lab:chaos -- --runs 1 --scenario f2
pnpm lab:chaos -- --selftest
```

Each run writes `<short-sha>-<scenario>.json` and `<short-sha>-<scenario>.md` here, where the short sha is
`git rev-parse HEAD` at the moment of the run and `treeClean` records whether the tracked tree matched it. The
scenario is in the name because one revision can carry more than one ledger. Nothing is committed automatically,
and the generated markdown is normalised by `pnpm run format` before it is committed.

## What this proves, and what it does not

It proves that on this host, at the recorded revision, N consecutive iterations of the named scenario produced
exactly one order, one settlement and one published result with the golden hash, and it records how long each
recovery took. It does not prove a distribution, a bound for other hosts, or anything about a funded chain: the
sample is small by design, the database is disposable, and the payment adapter is simulated.

The first recorded ledger on this host, with its revision and host, is in the JSON and markdown files beside this
document.
