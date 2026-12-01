# 04 — Payment integration, recovery, and guarantees

## Supported payment contract

Real profile: x402 v2; exact EVM payment; EIP-3009 path; Base Sepolia (CAIP-2 eip155:84532); the officially documented test USDC asset verified at M0. No mainnet, Permit2 fallback, alternate asset, or second chain.

The default simulated profile uses the same application contract but returns explicitly synthetic payment outcomes. It does not claim cryptographic verification or blockchain settlement.

Use official SDK types and challenge/payment encoders. Keep a narrow PaymentAdapter boundary with verify, settle, and reconcile outcomes. Its exact library calls must be compiled and exercised at M0.

Do not assume a middleware's default handler ordering matches paid async admission. The API coordinates the durable intent and settlement boundary explicitly using the official SDK/core and facilitator interfaces.

M0 confirmed this against x402 2.28.0 ([ADR-017](M0_DECISIONS.md)): `@x402/express` runs the route handler after verification and before settlement, and `@x402/fetch` signs a new authorization for every 402 and cannot resend one after a dropped response. The application calls `x402ResourceServer.verifyPayment()` and `settlePayment()` directly, and the buyer uses `x402Client.createPaymentPayload()` once per intent.

## Buyer algorithm

1. Persist run, idempotency key, canonical input hash, and order reference before paying.
2. Request the order purchase URL without payment; receive 402.
3. Check exact network, asset, payTo, amount, scheme, origin, and timeout against local policy.
4. Create one SDK payment payload. Persist it privately before dispatch.
5. Dispatch it with a bounded timeout.
6. On 202 or an authoritative recovered order, poll/read without another payment.
7. On connection loss or ambiguous outcome, query the same authenticated order. Never let a generic automatic payment wrapper make a fresh nonce simply because another 402 is returned.
8. Resume the same private journal across buyer process restart. A deliberate new run uses a new key only after the previous outcome is known or explicitly abandoned by the operator.

The buyer serializes journal creation, writes through an atomic temporary-file replacement, and retains private state on its named volume. The duplicate scenario creates one authorization first, then sends the same payload twice; two concurrent signing operations must never race to create different nonces for one intent.

Use official SDK authorization creation, but control retry policy. A convenience paying-fetch wrapper that silently creates a new payload is not appropriate for ambiguous recovery without verifying its behavior.

## Server algorithm

**Not built in v0.1.0.** This section describes the intended real-payment path. `PurchaseService` refuses any adapter other than the simulated one and `AVAILABLE_PAYMENT_MODES` is `["simulated"]` (ADR-070), so steps 2–6 below run only against the simulator; the funded path, including the chain-scan start block in step 4, is unimplemented.

1. Create intent before challenge; reject invalid input before payment.
2. On the paid request, decode it, match it to the immutable intent's requirements, and refuse it if its claimed payer is not the order's expected payer. If its (network, asset, payer, nonce) is already bound, compare the stored fingerprint and return the existing order state without contacting the facilitator; a binding to another order is `authorization_bound_elsewhere`. This lookup precedes verification because a consumed authorization no longer verifies (ADR-018).
3. For an unbound authorization, compare its SDK-verified signed fields with the immutable intent and expected buyer, then bind (network, asset, payer, nonce) to this order in a durable transaction, locking the order row, before any settle call. A second concurrent request with that authorization recovers the existing state; it does not dispatch another settlement.
4. Persist SUBMITTING and a bounded chain scan start block before invoking settlement.
5. Invoke the official settlement implementation outside the transaction.
6. A success receipt is validated against expected chain, token, payer, payTo, amount, and configured confirmations. Confirmation policy must be explicit; two included blocks is the initial testnet target, not a claim of economic finality.
7. Commit SETTLED, QUEUED order state, one admission outbox row, and events together.
8. Return 202 with order/status/result references and the SDK's appropriate settlement response header.
9. If settlement outcome or persistence is uncertain, leave durable evidence for reconciliation. Return an application-level recoverable status when possible; never claim “nothing was charged” from a timeout.

Settle outcomes observed at M0 (ADR-019): `success: true` is the only admission path. `settlement_pending` is returned (not thrown) with the broadcast hash after the SDK's one automatic retry of the identical payload; a facilitator HTTP timeout throws `FacilitatorTimeoutError` even when the transfer happened; a repeated settle of a consumed authorization returns `invalid_exact_evm_nonce_already_used`, which is evidence of a prior use, not a rejection. All of these record UNRESOLVED. The facilitator's success means it saw a successful receipt; the two-block confirmation target in step 6 still needs the application's own RPC check. The exact client signs `validAfter = 0` and `validBefore = now + maxTimeoutSeconds`, so an authorization whose nonce is still unused at a confirmed block after `validBefore` can never settle; that is the definitive negative evidence available to the reconciler.

If a transaction commits but the HTTP response is dropped, the same authenticated purchase returns the existing admitted order without re-settling. This application recovery lookup is separate from SDK replay handling.

## Chain/database gap

A transfer and a Postgres write cannot be made atomic here. The design recovers the gap; it does not remove it.

The reconciler scans SUBMITTING/UNRESOLVED rows after startup and periodically. Known hashes use receipts. If a hash was lost, scan bounded block ranges from the pre-dispatch block for the expected asset's EIP-3009 AuthorizationUsed and associated Transfer evidence.

Check event emitter, chain, authorizer, nonce, recipient, exact amount, transaction receipt, canonical block, and confirmation policy. A nonce-used flag alone is not proof this order was paid. If logs cannot unambiguously establish the expected transfer, keep the outcome unresolved for manual inspection.

RPC reads must have timeouts, bounded ranges, retry backoff, and scan-progress persistence. An incomplete scan or unavailable RPC is never negative payment evidence. On v1 testnet, a later reorg after accepted confirmations is a documented limitation; no production-finality guarantee.

The maintainer must demonstrate a settlement followed by an injected DB-write failure, then recovery from chain evidence before declaring this path complete.

## Exactly four public scenarios

| Scenario               | Fault boundary                                                                               | Recovery and expected evidence                                                                          |
| ---------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| F1 Drop response       | After SETTLED + admission/outbox transaction commits, before 202 reaches buyer               | Buyer keeps its original journal; same order is recovered; no second authorization or credited transfer |
| F2 Duplicate purchase  | Two concurrent calls with same authenticated buyer/key/body and original authorization       | One intent/order; one authorization binding; one credited transfer; duplicate notifications tolerated   |
| F3 Crash worker        | Supervisor kills worker child after attempt claim and checkpoint, before final result commit | Real child exit; unfinished attempt; no result; payment remains settled                                 |
| F4 Restart and recover | Start worker child or restart services against the same persistent volumes                   | Eligible retry executes; new generation publishes one result; later reads return identical bytes        |

F3 and F4 are intentionally a pair. F4 also documents a manual API/worker/buyer container restart. The UI must not imply it restarted Postgres or the entire host.

Extra crash cutpoints are internal correctness tests, not additional public scenario buttons.

M4 implements the four as lab controls ([ADR-051 to ADR-055](M4_DECISIONS.md)); none changes a payment, admission, fencing or result rule. F1's barrier is reached only by a paid request whose payment is already SETTLED, so the drop always follows the committed admission. F2 sends one journaled authorization twice; the existing binding rules decide. F3's kill is SIGKILL of the supervisor's own child after it parked at `worker_after_claim`; the recorded exit is what the supervisor observed. F4 recovers only through pg-boss heartbeat-loss retry and the order's generation fence; recovery is measured from the recorded exit to `results.created_at`. Evidence: [docs/evidence/m4-scenarios.md](evidence/m4-scenarios.md).

## Guarantees and conditions

| Claim                                       | Precise boundary                                                                                                    |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Idempotent order creation                   | Same retained database, run, authenticated buyer, key, and input hash                                               |
| Authorization binding                       | One validated real authorization identity maps to one order                                                         |
| No automatic duplicate payment on ambiguity | Buyer retains its journal; server reserves authorization before dispatch; no fresh nonce is generated automatically |
| Durable paid admission                      | Settled admission and outbox record committed to surviving Postgres                                                 |
| Retried execution                           | pg-boss redelivery and configured attempt bounds; dependent services must return                                    |
| Single published report                     | Unique result row plus conditional generation check                                                                 |
| Recoverable result                          | Database survives and caller still has valid local access                                                           |
| Inspectable timeline                        | Commit-ordered per-run events retained and replayed by cursor                                                       |

## Non-guarantees

No universal exactly-once execution or arbitrary external side effects; no chain/database atomicity; no availability during indefinite RPC/database outage; no result recovery after volume destruction; no automatic refunds; no escrow; no guarantee of report business accuracy beyond the deterministic fixture; no production-finality or reorg repair; no proof that all x402 services behave similarly.

A failed paid job remains a paid failed job with a visible manual-resolution status. Refund execution is out of scope.

## M0 compatibility and subsequent funded-proof evidence

Official imports compile; actual headers decode; one valid SDK authorization verifies in the real profile; verify and settle are separate; facilitator supported-pair check works; funded evidence must show one testnet payment settling to the expected transfer (M0 may explicitly defer this for unavailable funding/access under docs/08_BUILD_PLAYBOOK.md; it remains required before M7 or verified-testnet claims); retry behavior is observed; unknown outcomes do not cause a new signature.

Relevant primary references are cataloged in docs/13_DECISIONS_AND_SOURCES.md. Exact versions and source revisions belong in the compatibility evidence file created by M0.

M0 status (19 October 2026): official imports, header encoding, authorization creation, verify/settle separation, receipt handling, supported-pair checks, retry behavior, and the no-fresh-signature boundary are evidenced in [compatibility evidence](evidence/compatibility.md) using the official facilitator code with a stubbed chain boundary. Real verification against Base Sepolia, the live x402.org supported-pair check, and funded settlement are blocked in the M0 environment and remain open.
