# M1 foundation status

M1 (workspace, persistence and deterministic report) passed independent technical review on 28 October 2026 at implementation revision `0b24d7c64cbc07e4a25f91d8635e056ba5a19df9`, based on merged `main` at `be4ff43412c6cf64350ac825dcb0c6ab5c59ee90`. All five review findings are closed. It merged as PR #2 (`e141aa9`), and M2–M7 have since merged. The review revision `0b24d7c` is no longer reachable from a branch after the task branch was deleted; the same M1 code is on `main` at `e141aa9` (`docs/evidence/m7/fabricated-evidence-audit.md`).

This remains the M1 record. The [M0 status](M0_STATUS.md) remains the M0 record; the root documents describe the tree that followed. Use the documents linked below for the implemented commands, decisions and evidence.

## Delivered behavior

- A pnpm workspace in strict TypeScript: shared contracts, the deterministic report, persistence (migrations, roles, events), server runtime support, and API, worker, buyer and dashboard entrypoints.
- One ordered SQL migration for every docs/03 table, with a checksummed history, an advisory migration lock, separate administrative, migration and runtime roles, and the queue schema installed through pg-boss's public API with the M0 measured settings.
- SQL-enforced invariants: one active run, immutable ownership, input and quote, exact integer amounts, a globally unique real authorization identity, a transaction credited once, mode-separated simulated evidence, admission inseparable from its outbox row, completion inseparable from one immutable result, generation fencing, and append-only events ordered by a database-allocated per-run sequence.
- A strict CSV parser and canonical report generator that reproduces the golden bytes and SHA-256 by computing them.
- One buyer at a time: the daemon, or the CLI while it acts, holds a fail-closed lock on the buyer state volume; ambiguous ownership means busy, never two holders (ADR-029, revised for M1-R2).
- An API that refuses to start unless its configuration, schema, role, queue schema, fixture and built dashboard check out, then serves `GET /api/health` and the dashboard. A worker supervisor that starts one fixed idle child. A buyer CLI and daemon that keep private state and report that purchasing is not implemented. A status page labeled SIMULATED PAYMENTS.
- `pnpm lab:init`, `lab:doctor`, `lab:up`, `lab:down` and `lab:buyer` as shell-free Node wrappers, a Compose stack (PostgreSQL 17.11 by digest, migration step, API on loopback only, worker, buyer daemon and CLI) and one image.

## Validation and limits

Independent verification used Node 24.22.0, pnpm 12.14.0 and PostgreSQL 17.11. Frozen install and strict build passed on Windows and Linux. The [portable review summary](docs/evidence/m1/independent-review.json) records exact tested revisions and scopes; [M1 evidence §8](docs/evidence/m1/README.md#8-independent-technical-acceptance--28-october-2026) separates these runs from the historical implementing-environment observations.

| Check                     | Result                                                                                                                                                                                                                                                                          |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Windows unit tests        | 156 passed, 6 platform skips at `2342844`; the final correction changes only the worker signal assertion and documentation                                                                                                                                                      |
| Linux unit tests          | 158 passed, 4 Compose configuration skips because that disposable test image has no Docker CLI; those checks passed on Windows and actual Compose was exercised separately                                                                                                      |
| PostgreSQL integration    | Linux final revision 47/47; Windows DB 39/39 and API 5/5 at `2342844`, followed by worker 3/3 at the final revision                                                                                                                                                             |
| M0 regression             | 63/63 on Linux; source and evidence unchanged                                                                                                                                                                                                                                   |
| Canonical report          | Exact 574-byte UTF-8 output, no trailing newline; SHA-256 `345bffa8eed15f8253fb77cd5fc8b90a9eef316885879fa281b0b2f6f044316f`                                                                                                                                                    |
| Actual Docker and Compose | Fresh no-cache image build, healthy services, successful migration, exact production UI bytes, headless buyer exclusion, idempotent init, and retained database/buyer state across down/up; the final revision was rebuilt and started with retained database and journal bytes |

Application containers run as the non-root `node` user with read-only root filesystems. PostgreSQL has no published port; only the API is bound to host loopback. Runtime roles have no elevated PostgreSQL role flags. The lab remained idle, with zero orders, payment intents, payments, admissions or results; application logs contained none of the disposable credential values.

Review findings closed by independent reproduction:

- **M1-R1:** missing root TypeScript configuration in the build stage. Actual image build and Compose startup now pass.
- **M1-R2:** two lease acquisitions during incomplete file publication. The directory lock replaces that lease; real multi-process interleavings pass on Windows and Linux.
- **M1-R3:** Windows path and file-URL handling. Original assertions are retained and the Windows suites pass.
- **M1-R4:** a buyer test waited forever after an expected failed acquisition. The child harness skips remaining steps after failure; the test still runs with its original timeout and passes on Windows.
- **M1-R5:** the worker child-death test expected a Unix signal name on Windows. Unix retains that assertion; every platform still checks unexpected child exit, supervisor failure, failed status and an unhealthy result. Final Windows worker tests pass.

Remaining limits: the unchanged M0 suite's Unix `0600` journal-mode assertion is not portable to native Windows, so its canonical regression acceptance uses Linux. Native macOS remains unverified. The buyer lock assumes one host clock and local atomic filesystem operations; suspension or forward clock jumps can remove its timing margin, and later purchases must retain database-level fencing. M1 implements no purchase, settlement or job execution. Funded Base Sepolia settlement, live facilitator support, on-chain token metadata and confirmation-depth proof remain deferred.

## Review materials

- [M1 command contract](docs/M1_TOOLKIT.md)
- [M1 decisions](docs/M1_DECISIONS.md)
- [M1 evidence](docs/evidence/m1/README.md)
- [Portable independent review summary](docs/evidence/m1/independent-review.json)
- [Data model and states](docs/03_DATA_AND_STATES.md) and [payment recovery contract](docs/04_PAYMENTS_AND_RECOVERY.md)
- [M0 status](M0_STATUS.md)

## Next steps

1. Done: the owner merged the M1 foundation as PR #2 (`e141aa9`). No release follows automatically.
2. Later milestone work requires its own bounded implementation and evidence. This M1 record makes no purchase or execution claim.
