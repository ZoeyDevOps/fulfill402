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

Every process an iteration starts (API, worker supervisor, each buyer) is registered with one cleanup owner the
moment it is spawned, so a failure during readiness or operator login still stops it. Teardown then closes the SQL
pool, removes the secret files and the buyer state directory, and drops the database, attempting every step even
when an earlier one fails; a failed step, including a failed drop, is recorded as a failure in the ledger.

- `f3f4` arms `crash-worker` at `worker_after_claim`, buys, and waits for the `worker.process_exited` event
  correlated with the purchased order. That event must name an attempt generation of at least 1 whose attempt is
  still unfinished; nothing is substituted when it does not. It then arms `restart-recover`: the supervisor forks a
  new child, pg-boss retries the job after heartbeat loss, and the new child claims the next generation and
  publishes. The published generation must be strictly greater than the killed one. A second buyer process then
  recovers the same order from its journal and must report `recovered: true` and the same order id (ADR-053,
  ADR-054).
- `f4` is an alias of `f3f4`: a recovery needs a kill on the same lab.
- `f3` stops after the kill, with the same correlated exit and unfinished killed attempt. Its payment must be
  `SETTLED`, no attempt may have `SUCCEEDED`, and the ledger must show no result, one order and one settlement; the
  `generation`, `admittedToPublishedMs` and `sha256` fields are `null` or empty because a killed run has nothing
  to publish.
- `f2` arms `duplicate-purchase`, the operator consumes it once, and the buyer sends one journaled authorization
  twice concurrently (ADR-055). The buyer must report two copies, both naming the order it reports. The database
  must then show exactly one payment row and one `(payer, nonce)` binding for that order, and no other payment.
- `f1` arms `drop-response`, starts the buyer as a process, waits for the recorded barrier
  `after_admission_commit_before_http_response`, releases it by name and only then awaits the buyer. The buyer
  must report `recovered: true` (it read the order back after the dropped response) and the API logs
  `lab_response_dropped`.

## The nine fields

| Field                   | How it is measured                                                                                                                                                                          |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `runId`                 | the run the lab created for this iteration                                                                                                                                                  |
| `admittedToPublishedMs` | database clock: `app.orders.created_at` to `app.results.created_at`; `null` for a killed run without a result. See the note below the table                                                 |
| `attempts`              | `app.job_attempts`, `generation:state` per row, ordered by generation                                                                                                                       |
| `generation`            | the published result row's generation, at least 1, and at least 2 for `f3f4`; `null` for a killed run                                                                                       |
| `orderIdStable`         | one distinct order id for the run, equal to the id the buyer reported and to the id a second buyer reports after recovery. A second order, or a result on a different order, makes it false |
| `orders`                | `count(*)` over `app.orders` for the run — must be 1                                                                                                                                        |
| `settlements`           | `count(*)` over `app.simulated_settlements` on the fresh database — must be 1                                                                                                               |
| `results`               | `count(*)` over `app.results` — must be 1 for a recovery scenario, 0 for `f3`                                                                                                               |
| `sha256`                | `app.results.sha256` — must be the bundled golden fixture; empty for `f3`                                                                                                                   |

Despite its name, `admittedToPublishedMs` starts when the order row is created, not when payment settles. The
order exists before the buyer's payment is set up and settled, so the interval can include payment setup and
settlement time as well as queueing, execution and, for `f3f4`, the kill and recovery. Read it as order creation
to publication, not as an execution or recovery time.

Counts are read after the published result exists for a recovery scenario, and immediately after the recorded
exit for `f3`. The JSON document is validated by `assertSafePayload` in evidence mode, with only the run
identifiers, the tested revision and the golden hash allowed as public values. A published hash other than the
golden one is recorded as a failure and blanked rather than written. Both the JSON and the markdown are refused if
they contain the buyer token, the operator code, or the admin password from `F402_TEST_ADMIN_URL` in either its
URL-encoded or its decoded form.

Each failure line is structured text built by the harness: a context such as `iteration 2 did not complete` and
the error's message flattened to one line, at most 140 characters. No child process output is ever included. A
detail that names a lab secret, or that the evidence tripwire would refuse (an order id, a hash, a URL), is
replaced by `detail withheld`, so the failed ledger can still pass `assertSafePayload` and be written. The
`command` field is rebuilt from the parsed options, never copied from the raw arguments, and `--out` must be a
plain repository-relative path.

The harness refuses to start unless `git rev-parse --verify HEAD` names a commit and `git status` succeeds. A
failed `git status` is never read as a clean tree.

## The guard

The harness exits non-zero and writes `outcome: "failed"` for any of these:

- a missing field;
- a run id that is not one;
- other than exactly one order or one credited settlement;
- a changed order id;
- the wrong number of published results for its scenario;
- a generation that is not a positive integer, or that did not advance past the killed attempt for `f3f4`;
- a duration that is not a positive integer;
- a hash other than the golden fixture;
- for a kill-only `f3` row: a duration, a hash, or a successful attempt.

`pnpm lab:chaos -- --selftest` runs that guard over synthetic iterations without a database. It accepts five
honest rows, one per scenario plus the `f4` alias, and the honest `f3` row carries only a running attempt. It then
checks 24 dishonest rows. Each must be refused by exactly the one guard line it targets, which includes the generic
missing-field check (an empty `attempts`) and the kill-only hash check. Three more cases check that failure text
stays bounded, single-line and tripwire-safe. If a single guard line is disabled, its case prints `FAIL` and the
selftest exits non-zero, which is how the guard is proved to bite.

## Reproducing

```bash
pnpm build
# A disposable PostgreSQL 17 admin connection, supplied through the environment and never committed.
# Keep the single quotes: they stop the shell from interpreting characters in the password.
export F402_TEST_ADMIN_URL='<disposable admin connection URL>'
pnpm lab:chaos -- --runs 3 --scenario f3f4 --out docs/evidence/chaos/f3f4
pnpm lab:chaos -- --runs 1 --scenario f3 --out docs/evidence/chaos/f3
pnpm lab:chaos -- --runs 1 --scenario f2 --out docs/evidence/chaos/f2
pnpm lab:chaos -- --runs 1 --scenario f1 --out docs/evidence/chaos/f1
pnpm lab:chaos -- --selftest
```

`pnpm build` is needed because the API serves the built dashboard. Replace the placeholder, including its angle
brackets, with the real URL inside the quotes; left as is, it is refused as not a URL before anything starts.

Each run writes `<short-sha>.json` and `<short-sha>.md` in its `--out` directory, where the short sha is
`git rev-parse HEAD` at the moment of the run and `treeClean` records whether the tracked tree matched it. Each
scenario uses its own directory because a revision carries one scenario per directory: the harness refuses to
overwrite a ledger that records a different scenario. The harness never commits; the conductor commits a ledger
only after the gate, and the generated markdown is normalised by `pnpm run format` before it is committed.

## What this proves, and what it does not

It proves that on this host, at the recorded revision, N consecutive iterations of the named scenario produced
exactly one order, one settlement and, for a recovery scenario, one published result with the golden hash, and it
records how long each recovery took. It does not prove a distribution, a bound for other hosts, or anything about
a funded chain: the sample is small by design, the database is disposable, and the payment adapter is simulated.
