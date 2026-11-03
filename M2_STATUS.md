# M2 purchase status

M2 (one idempotent purchase) is implemented on task branch `task/m2-purchase`, based on merged `main` at `e141aa91edb9edee481262559d2a6d1dbf1a1c4e`. Its runtime code was validated at checkpoint `fbd3835c2b59f2bddc2699fbfbd2ebb87a5864ce`, here and independently on Windows and with real Docker Compose; later commits change documentation only. It awaits owner integration; this status does not imply acceptance, merge or release. No M3 work is started.

This is the current milestone handoff. The [M1 status](M1_STATUS.md) and [M0 status](M0_STATUS.md) remain the earlier records.

## Delivered behavior
- **Authenticated, idempotent intents.** The buyer creates an order with its bearer credential and an `Idempotency-Key`; the same key and input return the same order, a changed input conflicts before any payment, and each order keeps an immutable quote.
- **One authorization, bound before dispatch.** A paid request is matched to the order's quote and the expected payer; its authorization identity is looked up before verification and bound to exactly one order, with the order row locked, before settlement. Reuse under another order or key is refused.
- **Explicit simulated settlement.** The simulator records each settlement in its own committed journal before admission; admission commits the settled payment, the queued order, one outbox row and the events together. A recorded settlement whose admission was lost is admitted once on the next read. Everything simulated is labeled simulated.
- **A buyer that never signs twice.** The buyer journals its intent, order, single authorization and dispatch marker privately before sending, and after a lost response, an unresolved outcome or a restart of either side reads and resumes the same order with the same authorization. A payment left in flight by an API restart resumes only when that same authorization is resent.
- **Operator and lab entry points.** `pnpm lab:run` creates or reports the one active simulated run; `pnpm lab:buyer purchase --run <id>` buys through it. The operator bootstrap code, the session cookie and the buyer credential are never printed or logged.
- **The official SDK path.** The Base Sepolia adapter and the buyer's SDK authorization factory are compiled and tested with the official SDK against local stubs; they enforce the fixed policy, trusted payee and origin, receipt evidence and unresolved outcomes. They are not wired into the API, which still refuses `PAYMENTS_MODE=base-sepolia`.

## Validation and limits
On Node 24.22.0, pnpm 12.14.0 and PostgreSQL 17.11, after a clean frozen install: strict build, 240 unit tests with none skipped, 69 real-database integration tests, the 63-test M0 regression (M0 evidence not rewritten), and an end-to-end purchase through the API, `lab:run` and the buyer CLI including restarts and an API outage. T01, T02, T03, T04, T13, T14 and T16 pass. Of 14 deliberate mutations of the purchase code, 13 were caught and one is equivalent (behavior unchanged). Independent validation of `fbd3835`: native Windows build, 233 unit tests with 7 platform skips and all 69 integration tests; real Docker Compose with healthy services, `lab:run`, one admitted purchase and recovery of the same order after an API restart. Details are in [M2 evidence](docs/evidence/m2/README.md).

The draft received as `6651e57` did not build and had failing tests; those defects, three independent review findings and eight findings of an internal review were corrected and covered by tests (evidence §5).

Not run in this environment: Docker (no daemon) and Windows, both verified independently; macOS was not verified. Deferred: funded Base Sepolia settlement, the live facilitator, on-chain token metadata and confirmation-depth proof. Limits: a stalled payment resumes only by a resend after an API restart, with one API process at a time; an unresolved payment without recorded settlement waits for the M3 reconciler; admitted orders are not executed yet.

## Review materials
- [M2 decisions](docs/M2_DECISIONS.md) (ADR-034 to ADR-041)
- [M2 command contract](docs/M2_TOOLKIT.md)
- [M2 evidence](docs/evidence/m2/README.md)
- [Payment recovery contract](docs/04_PAYMENTS_AND_RECOVERY.md), [data model and states](docs/03_DATA_AND_STATES.md) and [API contract](docs/05_API_AND_EVENTS.md)

## Next steps
1. Compare the final tree with `fbd3835` (documentation only) and rerun anything affected; `pnpm lab:down && pnpm lab:up --headless` with the order retained remains a useful container check.
2. Zoey integrates through a neutral branch with an owner-authored commit.
3. Next assignment: M3 (outbox dispatch, worker execution with fenced results, settlement reconciliation and protected access).
