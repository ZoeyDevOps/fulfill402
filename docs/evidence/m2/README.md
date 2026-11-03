# M2 purchase evidence

**Milestone:** M2 (F402-008 to F402-012) · **Run:** 3 November 2026 · **Base:** `main` at `e141aa9` · **Received draft:** `6651e57` · **Validated runtime:** `fbd3835`

This file records what was actually run for M2: unit and process tests, real PostgreSQL 17.11 integration tests, an end-to-end purchase through the normal entry points, deliberate mutations of the purchase code, independent Windows and Docker validation (§8), and what was not exercised. The runtime code and tests are those of the validation checkpoint `fbd3835c2b59f2bddc2699fbfbd2ebb87a5864ce`; later commits on the branch change documentation only. M0 and M1 evidence are unchanged. No test contacts a facilitator, RPC endpoint or blockchain; simulated settlement is not chain evidence.

## Summary

| Gate item | Status | Evidence |
| --- | --- | --- |
| T01: 20 concurrent creates with one key and body | **Passed**: one order, one intent and one intent event, the same id returned | §3 |
| T02: same key, changed body | **Passed**: `409 idempotency_conflict` before any payment | §3 |
| T03: one authorization under another order or key | **Passed**: `409 authorization_bound_elsewhere`, no verification, settlement or admission | §3 |
| T04: settlement recorded, admission transaction aborted | **Passed**: durable unresolved payment; a later read by a fresh API admits it exactly once | §3 |
| T14: unresolved payment and impatient retries | **Passed**: no new authorization, verification, settlement or challenge; nothing admitted | §3 |
| T16: wrong chain, asset, recipient, payer or amount | **Passed**: refused before signing (buyer, SDK factory) and before dispatch (server) | §3 |
| T13: HEAD and OPTIONS on the purchase route | **Passed**: `405`, no payment logic | §3 |
| Simulated purchase through `lab:run` and the buyer CLI | **Passed** natively against a real API process and PostgreSQL 17.11, including restarts | §4 |
| Official SDK path | **Compiled and passed against local stubs** (official SDK, M0 local facilitator, stubbed chain); not wired to the API (ADR-040) | §3 |
| Docker image and Compose with M2 | **Passed independently** at `fbd3835` (image build, health, `lab:run`, purchase, API restart recovery); not runnable in this environment, which has no Docker daemon | §8 |
| Native Windows | **Passed independently** at `fbd3835`: build, 233 unit tests with 7 platform skips, 69 integration tests | §8 |
| Funded Base Sepolia settlement, live facilitator, chain metadata and confirmations | **Deferred**, as at M0 and M1 | §7 |

## 1. Environment
Linux cloud container, Node 24.22.0, pnpm 12.14.0 (Corepack), PostgreSQL 17.11 on loopback port 54317 (`scripts/m0/postgres17-native.sh`). Docker CLI 29.8.2 with Compose 5.6.0 and no reachable daemon, so the Compose model is checked statically only. Integration tests created and dropped their own databases and roles.

## 2. Commands and results
On the tree of `fbd3835`, after removing every `node_modules`:

| Command | Result |
| --- | --- |
| `pnpm install --frozen-lockfile` | 187 packages from the lockfile |
| `pnpm build` | strict typecheck of 11 packages, then the dashboard bundle |
| `pnpm test` | 240 tests in 9 packages, none skipped: contracts 30, lab scripts 29, web 5, report 47, runtime 5, db 6, payments 54, api 5, buyer 59 |
| `pnpm test:integration` | 69 tests: db 39, worker 3, payments 2, api 25 |
| `pnpm m0:check` (M0 evidence not rewritten) | 63 tests: guard 29, SDK 17, boundary 11, queue 6 |

The payments, buyer and `lab:run` unit suites were also run on that tree in a network namespace with only loopback (an outside connection failed with `ENETUNREACH`): payments 54, buyer 59 and `lab:run` 2 passed, so none of them needs a network.

## 3. What the tests establish
API purchase integration tests (`apps/api/test/integration/purchase.test.ts`, real API process code and PostgreSQL):
- T01, T02 and an unknown run refused as `invalid_request` before any payment.
- Binding before dispatch: while the first paid request is stopped after binding, 20 concurrent copies of its authorization return `202` with the same order, no challenge and no second settlement; afterwards exactly one settlement and one outbox row exist.
- 20 concurrent paid requests with one unbound authorization produce one binding and one settlement.
- T03; a binding refused when the run closed during verification; T04 with recovery by a separately started API; T14; T16; recovery of an admitted order without payment headers, repeating its receipt; T13, with `Allow: POST` on the purchase route and `Allow: GET` on the read routes.
- A dispatch abandoned by an earlier API process (its process stopped after binding): reads, unpaid requests and a different authorization never dispatch it; five concurrent resends of the journaled authorization to a restarted API resume it exactly once; the first process resuming late admits nothing twice; the timeline records one resumed submission.
- A resend that read the payment as abandoned just before another resend resumed and admitted it does not dispatch again (the interleaving the internal review reproduced, made deterministic with a pause point).
- Local authentication: only credential hashes stored; missing or invalid credentials refused before any order is revealed; the operator cookie is `HttpOnly` and `SameSite=Strict` and revocable; bootstrap needs the browser Origin even when an `Authorization` header is present, and is rate-limited; hostile Host or Origin, non-JSON bodies and a valid body padded past 16 KiB are refused before an order exists; the `lab:run` flow creates and then reports the run through the real routes.

Payments (`packages/payments/test`): the fixed policy and canonical hash; the simulated journal under 20 concurrent settlements and after restart (integration); the official SDK adapter with the M0 local facilitator and stubbed chain, which admits only with full receipt evidence and keeps `settlement_pending`, thrown settlement and a nonce already used unresolved; and the SDK authorization factory, which refuses before signing a substituted payee, asset, amount, timeout, signing-domain field, resource origin or order in the challenge, a retained quote whose payee or origin differs from the trusted terms, and a quote ending within the 120-second authorization lifetime.

Buyer (`apps/buyer/test/unit`): the journal's immutable phases and orphan refusal; the purchase client's single authorization across lost intent, lost paid and lost recovery responses and restarts; one idempotency key per intent (orders counted per distinct key); resending the identical authorization for a stalled submission and not resending an expired one; refusing changed challenge or quote terms before signing; serialized competing processes; and the CLI's run requirement, buyer lock exclusion and journal retention.

## 4. End-to-end run through the normal entry points
Native processes against a fresh PostgreSQL 17.11 database, with `F402_LOCAL_DIR` set to a scratch directory, run on `fbd3835` (and with identical results on the tree before the last review fixes):
1. The migration command applied migration 1; `lab:init` created the five credentials and kept the prepared `compose.env`.
2. The API refused `PAYMENTS_MODE=base-sepolia` at startup with `unsupported_profile`, then started in simulated mode with health reporting `simulated_admission`.
3. `lab:run` created the run; a second `lab:run` reported the same active run.
4. The buyer CLI refused `purchase` without `--run` (exit 2); `purchase --run <id>` printed `admitted`, `SETTLED`, `QUEUED`.
5. A second purchase recovered the same order (`recovered: true`); the journaled authorization file was byte-identical.
6. After an API restart the purchase again reported the admitted order; the status route answered `202` with the buyer credential and `401` without.
7. With the first run closed and a second run created by `lab:run`, a purchase attempted while the API was stopped exited 1 with only the intent journaled; after the API returned, the same command admitted it.
8. The database then held 2 orders, 2 settled payments, 2 simulated settlements, 2 outbox rows, 2 queued orders and no results; the first run's events were `run.started`, `order.intent_created`, `challenge.issued`, `payment.submission_started`, `payment.simulated_settlement`, `order.admitted`; exactly one authorization was journaled per run.
9. No credential value (buyer token, bootstrap code, database passwords) and no payment material appeared in any API, buyer, `lab:run` or migration log. The database and roles were dropped afterwards. (Two test databases left on the disposable server by review probes that timed out, created at 12:30 and 12:35, were dropped with their roles; the suites themselves leave none.)

## 5. Review of the received draft and its corrections
The draft `6651e57` was taken over and checked before use. As received, its strict build failed (4 type errors, among them a buyer `healthcheck` that had been deleted while still called, which would have failed the daemon's Compose health check at runtime) and 4 tests failed (an M1 health fixture in the web and buyer tests, the Compose secret assertions, and M1-era buyer CLI expectations). Those were corrected with the following:

| Finding | Source | Correction |
| --- | --- | --- |
| Web status fixture still declared M1 | independent Windows review | Fixture and capability assertions for M2; an M1 or unknown capability response is refused |
| `pnpm lab:run` named but missing | independent review | `lab:run` added (ADR-039); the 409 for an active run carries its id |
| SDK authorization factory checked the payee only syntactically and not the origin | independent review | Trusted origin and payee required before signing (ADR-040) |
| A payment stranded `SUBMITTING` when the API stops between binding and settling | implementation audit | Resumed only by a resend of the identical authorization after a restart (ADR-036) |
| A second resend could dispatch again from a stale read | internal review (reproduced) | Re-read under the resume claim |
| The official SDK signs `now + 120 s`, so a quote's last 120 s yield unusable authorizations | internal review (reproduced) | No challenge or signature within that window on the SDK path |
| Any `Authorization` header exempted bootstrap from the Origin check | internal review (reproduced) | Only an authenticated buyer is exempt |
| HEAD on read routes advertised `Allow: POST`; an unknown run returned an undocumented `run_not_found` | internal review | `Allow: GET`; `400 invalid_request` |
| Three tests passed for the wrong reason or overclaimed (order re-creation, body limit, a test name) | internal review | Tests strengthened or renamed |

The internal review also tried, and could not break: one order and one binding under concurrency, authorization reuse across orders and runs, a second authorization for an unresolved order, no challenge for an order with a payment, binding before settlement, atomic admission with its outbox row, unresolved never treated as rejected, receipt repetition, and the absence of secrets in logs, events and responses.

## 6. Deliberate mutations
Each change below was applied alone to the final code in a separate checkout, and the named suite was run. None stalled.

| Mutation | Suite | Result |
| --- | --- | --- |
| Resume without re-reading the payment under the claim | API purchase integration | caught (1 test failed) |
| Never resume an abandoned dispatch | API purchase integration | caught (2) |
| Resume regardless of when this process started (also in-process dispatches) | API purchase integration | caught (1) |
| Skip the check that a bound authorization belongs to this order | API purchase integration | caught (1) |
| Admit without the outbox row | API purchase integration | caught (7) |
| Unknown run answered with `run_not_found` | API purchase integration | caught (1) |
| Any `Authorization` header exempts a mutation from the Origin check | API purchase integration | caught (1) |
| HEAD on a read route advertises `Allow: POST` | API purchase integration | caught (1) |
| Buyer never resends a stalled submission | buyer purchase client | caught (1) |
| Buyer creates its order with a new idempotency key on every run | buyer purchase client | caught (3) |
| SDK factory skips the trusted quote policy | payments SDK | caught (2) |
| SDK factory does not compare the challenge with the quote | payments SDK | caught (6) |
| SDK factory signs a quote ending within 120 s | payments SDK | caught (1) |
| Remove the early "order already has a payment" return on an unpaid request | API purchase integration | not caught: equivalent mutation. The same check is repeated under the run lock a few lines later, which returns the status without a challenge, so behavior does not change |

The internal review's own probe of the resend race (§5), adjusted for the extra read the correction adds, recorded one settlement call and no resumed-submission event after admission.

## 7. Not verified, deferred and limits
- **Containers:** no Docker daemon is reachable here, so this environment checked the Compose model and the image stages only statically and by the stage rehearsal; the actual Compose path was verified independently (§8).
- **Windows and macOS:** Windows was verified independently (§8); macOS was not run.
- **Real payments:** the SDK adapter is not wired; `PAYMENTS_MODE=base-sepolia` is refused. Funded Base Sepolia settlement, the live facilitator, on-chain token metadata and confirmation-depth proof remain deferred.
- **Recovery limits:** a payment is resumed only by a resend of its authorization after an API restart, assuming one API process at a time. An `UNRESOLVED` simulated payment whose settlement was never recorded, or a stalled submission whose authorization has expired, stays unresolved until the M3 reconciler. Nothing executes the admitted order: the outbox dispatcher, worker execution and results arrive in M3.
- **The buyer lock** keeps two buyers from starting work together; it does not fence a delayed request already sent (ADR-029); the server's binding is the authority.

## 8. Independent validation of `fbd3835`
Reported by the independent reviewer on 3 November 2026, against `fbd3835c2b59f2bddc2699fbfbd2ebb87a5864ce`, on machines outside this environment. It is recorded here as received; it was not reproduced in this environment.

| Check | Result |
| --- | --- |
| Native Windows, Node 24.22.0, pnpm 12.14.0 | Frozen install and strict build passed; 233 unit tests passed with 7 platform skips; all 69 PostgreSQL 17.11 integration tests passed |
| Real Docker Compose | Image built; migration, API and worker healthy; `lab:run` created and then reported the same run; the buyer purchase was admitted once; after an API restart a buyer rerun recovered the same order; the buyer daemon health check passed |
| Database rows after the Compose run | orders 1, intents 1, payments 1, simulated settlements 1, outbox 1, results 0 |
