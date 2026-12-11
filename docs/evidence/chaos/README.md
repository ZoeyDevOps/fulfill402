# Chaos ledger

Measured evidence for the recovery claim: the fixed scenarios run N times against the real processes, with the
outcome counted in SQL rather than described in prose. Payments are simulated (ADR-070); this is not chain
evidence and no on-chain settlement is involved.

## Method

Each iteration gets a fresh database from `createMigratedTestDatabase()` (a disposable PostgreSQL 17 server named
by `F402_TEST_ADMIN_URL`) and its own API, worker supervisor with its fixed child, and buyer process — the same
entrypoints and the same authenticated loopback lab controls the F1-F4 suite uses
(`apps/api/test/integration/scenarios.test.ts`). Iterations run one after another; a failed iteration stops the
run and is still written as a failed ledger, so the file never claims more runs than it completed.

- `f3f4` arms `crash-worker` at `worker_after_claim`, buys, waits for the recorded `worker.process_exited`, then
  arms `restart-recover`: the supervisor forks a new child, pg-boss retries the job after heartbeat loss, the new
  child claims the next generation and publishes. A second buyer process then recovers the same order from its
  journal and must report the same order id (ADR-053, ADR-054).
- `f4` is an alias of `f3f4`: a recovery needs a kill on the same lab.
- `f3` stops after the kill. Its ledger must show no result, one order, one settlement and the recorded exit; the
  `generation`, `admittedToPublishedMs` and `sha256` fields are `null` or empty because a killed run has nothing
  to publish.
- `f2` arms `duplicate-purchase`, the operator consumes it once, and the buyer sends one journaled authorization
  twice concurrently (ADR-055).
- `f1` arms `drop-response`, starts the buyer as a process, waits for the recorded barrier
  `after_admission_commit_before_http_response`, releases it by name and only then awaits the buyer; the API logs
  `lab_response_dropped` and the buyer recovers by reading the same order.

## The nine fields

| Field                   | How it is measured                                                                                                                                                                          |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `runId`                 | the run the lab created for this iteration                                                                                                                                                  |
| `admittedToPublishedMs` | database clock: `app.orders.created_at` to `app.results.created_at`; `null` for a killed run without a result                                                                               |
| `attempts`              | `app.job_attempts`, `generation:state` per row, ordered by generation                                                                                                                       |
| `generation`            | the published result row's generation; `null` for a killed run                                                                                                                              |
| `orderIdStable`         | one distinct order id for the run, equal to the id the buyer reported and to the id a second buyer reports after recovery. A second order, or a result on a different order, makes it false |
| `orders`                | `count(*)` over `app.orders` for the run — must be 1                                                                                                                                        |
| `settlements`           | `count(*)` over `app.simulated_settlements` on the fresh database — must be 1                                                                                                               |
| `results`               | `count(*)` over `app.results` — must be 1 for a recovery scenario, 0 for `f3`                                                                                                               |
| `sha256`                | `app.results.sha256` — must be the bundled golden fixture; empty for `f3`                                                                                                                   |

Counts are read after the published result exists for a recovery scenario, and immediately after the recorded
exit for `f3`. The JSON document is validated by `assertSafePayload` in evidence mode, with only the run
identifiers, the tested revision and the observed hashes allowed as public values, and both the JSON and the
markdown are refused if they contain any of the three lab secrets.

## The guard

The harness exits non-zero and writes `outcome: "failed"` when any iteration shows more than one order, more than
one credited settlement, the wrong number of published results for its scenario, a changed order id, a missing
generation or duration, a hash other than the golden fixture, or a run id that is not one. `pnpm lab:chaos --
--selftest` runs that guard over synthetic iterations without a database: thirteen cases cover each condition,
including the kill-only rows. Disabling a single guard line makes its case report `ACCEPTED — the guard does not
bite` and the selftest exits non-zero, which is how the guard is proved to bite.

## Reproducing

```bash
pnpm build      # the API serves the built dashboard
F402_TEST_ADMIN_URL=postgres://<admin>:***@127.0.0.1:<port>/postgres pnpm lab:chaos -- --runs 3 --scenario f3f4
F402_TEST_ADMIN_URL=postgres://<admin>:***@127.0.0.1:<port>/postgres pnpm lab:chaos -- --runs 1 --scenario f2
F402_TEST_ADMIN_URL=postgres://<admin>:***@127.0.0.1:<port>/postgres pnpm lab:chaos -- --runs 1 --scenario f3
F402_TEST_ADMIN_URL=postgres://<admin>:***@127.0.0.1:<port>/postgres pnpm lab:chaos -- --runs 1 --scenario f1
pnpm lab:chaos -- --selftest
```

Each run writes `<short-sha>.json` and `<short-sha>.md` here, where the short sha is `git rev-parse HEAD` at the
moment of the run and `treeClean` records whether the tracked tree matched it. One revision carries one scenario
per directory: a second scenario at the same revision needs its own `--out` directory, and the harness refuses to
overwrite a ledger that records a different scenario. The harness never commits; the conductor commits a ledger
only after the gate, and the generated markdown is normalised by `pnpm run format` before it is committed.

## What this proves, and what it does not

It proves that on this host, at the recorded revision, N consecutive iterations of the named scenario produced
exactly one order, one settlement and, for a recovery scenario, one published result with the golden hash, and it
records how long each recovery took. It does not prove a distribution, a bound for other hosts, or anything about
a funded chain: the sample is small by design, the database is disposable, and the payment adapter is simulated.
