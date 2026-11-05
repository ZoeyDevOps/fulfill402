# 03 — Data model and state machines

Schema below is a contract for migrations, not a shipped migration. Store amounts as decimal strings at API boundaries and exact integers/NUMERIC in storage. Never use floating point for token amounts.

## Tables

| Table | Required data | Constraints and purpose |
| --- | --- | --- |
| demo_runs | id, payment_mode, state, next_event_seq, fixture_hash, started_at | One active run; row-lock source for event ordering |
| orders | id, run_id, buyer_id, idempotency_key, input_hash, job_type, dataset_version, state, current_generation, created_at, completed_at | UNIQUE(run_id,buyer_id,idempotency_key); immutable input/ownership |
| payment_intents | id, order_id, network, asset, pay_to, amount_atomic, scheme, resource_url, quote_expires_at, confirmation_depth | UNIQUE(order_id); immutable requirements snapshot |
| payments | id, order_id, intent_id, mode, payer, nonce, authorization_digest, valid_after, valid_before, state, dispatch_started_at, scan_from_block, tx_hash, receipt_block_hash, confirmed_at, error_code | UNIQUE(order_id); unique real authorization identity; no raw reusable signature in events |
| payment_reconciliation | payment_id, checks, next_check_at, last_outcome, scan_cursor, candidate_tx_hash | M3b reconciler schedule and real-payment scan progress; cursor never moves back, candidate kept; not a payment state (ADR-047) |
| simulated_settlements | authorization_identity, simulated_receipt_id, payer, pay_to, amount_atomic, created_at | Simulator-only journal; independent committed transaction before application admission; never chain evidence |
| admission_outbox | id, order_id, state, dispatch_attempts, next_attempt_at, delivered_at, last_error_code | UNIQUE(order_id); committed with paid admission |
| job_attempts | id, order_id, generation, queue_job_id, queue_retry_count, state, checkpoint, started_at, finished_at, error_code | UNIQUE(order_id,generation); diagnostic history |
| results | order_id, report_version, canonical_json_text, sha256, byte_length, created_at | PK(order_id); immutable final report |
| events | run_id, seq, event_type, entity_type, entity_id, correlation_id, mode, safe_payload, occurred_at | PK(run_id,seq); safe append-only projection |
| lab_commands | id, run_id, target, command, checkpoint, state, issued_at, applied_at | Fixed command enum; consume once, not arbitrary execution |
| lab_checkpoints | run_id, actor, name, generation, reached_at, released_at | Named deterministic barriers |
| local_sessions | token_hash, role, expires_at, created_at | Local operator/buyer authentication; no user account system |
| pg-boss schema | Library-owned queue records | Do not couple domain code to private library tables |

A simulation uses an explicit mode and simulated receipt identity. Its fake transaction reference cannot enter a real-chain unique index.

For real EIP-3009 payments, identity is (network, asset, payer, nonce), canonicalized after official verification. This identity is unique across all orders and runs in the retained database. Validate its complete signed fields against the immutable intent; the nonce alone is insufficient.

A raw SDK payload may be needed temporarily in the buyer's private journal for retry/recovery. The server stores validated fields and fingerprints for reconciliation, not a reusable signature in public evidence. If the pinned SDK requires a private server-side pending store, isolate it as secret state and document its lifetime/access in M0.

M0 result (x402 2.28.0): the resource-server path needs no server-side pending store. The decoded payload is held in memory only for the duration of the paid request; the server persists the authorization identity and a SHA-256 fingerprint of the signed fields and signature. The SDK's `PendingSettlementStore` belongs to the facilitator process (in-memory by default, keyed by signature) and is not Fulfill402 durability. Re-dispatching a SUBMITTING payment after a crash therefore needs the buyer to resend its journaled payload; otherwise the reconciler resolves it from chain evidence.

## Order state

```mermaid
stateDiagram-v2
    [*] --> AWAITING_PAYMENT
    AWAITING_PAYMENT --> PAYMENT_PENDING: authorization bound
    PAYMENT_PENDING --> PAYMENT_UNRESOLVED: outcome unknown
    PAYMENT_UNRESOLVED --> QUEUED: confirmed by reconciliation
    PAYMENT_PENDING --> QUEUED: confirmed and admission committed
    AWAITING_PAYMENT --> EXPIRED: quote expired before authorization
    PAYMENT_PENDING --> PAYMENT_REJECTED: definitive pre-dispatch rejection
    QUEUED --> RUNNING: worker generation claimed
    RUNNING --> RETRYING: retryable attempt failure
    RETRYING --> RUNNING: next attempt claimed
    QUEUED --> FAILED: queue job exhausted before any claim committed
    RUNNING --> COMPLETED: fenced result committed
    RUNNING --> FAILED: attempts exhausted
    RETRYING --> FAILED: attempts exhausted
```

A dead worker may leave RUNNING until queue recovery or startup reconciliation determines the attempt expired. Do not invent an immediate WORKER_FAILED event when the process cannot report its own death; the supervisor can report PROCESS_EXITED and the queue can later establish a retry.

QUEUED implies payment is confirmed according to the configured profile. A QUEUED order fails only when its own queue notification ended failed before any delivery committed a claim (M3a, ADR-045); it stays at generation 0. FAILED describes execution; it does not reverse a settled payment. COMPLETED and the result are terminal and immutable.

## Payment state

```mermaid
stateDiagram-v2
    [*] --> PREPARED
    PREPARED --> SUBMITTING: durable dispatch marker
    PREPARED --> REJECTED: invalid authorization
    SUBMITTING --> SETTLED: receipt confirmed
    SUBMITTING --> UNRESOLVED: timeout or interrupted persistence
    UNRESOLVED --> SETTLED: matching chain evidence
    UNRESOLVED --> REJECTED: definitive evidence of rejection
```

REJECTED after dispatch requires definitive evidence, not a timer or missing HTTP response. Absence of evidence remains UNRESOLVED. An expired authorization does not prove that it never settled earlier.

Quote expiry before a dispatch and authorization expiry after a dispatch are different concepts. Never turn an already-submitted payment into an expired unpaid order simply because the original quote expires.

## Attempt state
CLAIMED -> RUNNING -> SUCCEEDED / FAILED / STALE. A process death can leave an unfinished row. Recovery marks it ABANDONED when queue/attempt evidence establishes it is no longer current.

Every delivery claims a new generation while locking the run and order. A later generation supersedes earlier attempts. Finalization is conditional on current_generation = claimed_generation and a nonterminal executable state. Completed orders return the stored result without another publication.

Duplicate notifications can cause duplicate pure computation. V1 promises one stored result, not one CPU execution.

All attempt-owned state changes (progress, failure, completion, and abandonment) must check the current generation. A stale callback may append a diagnostic event but cannot change a newer attempt's order state.

## Invariants to encode in SQL and tests
- An order's canonical input and buyer cannot change.
- A real authorization cannot fund another order.
- A settled transaction cannot be credited to two orders.
- Paid admission and outbox insertion are inseparable.
- Completion and unique result insertion are inseparable.
- A stale generation cannot publish or overwrite a result.
- Every committed state change has its corresponding committed safe event.
- Result retrieval requires the local authenticated principal, not knowledge of an order UUID.
- The result hash is SHA-256 of the exact returned canonical UTF-8 bytes.
- Timestamp, attempt number, and order ID belong to delivery metadata, not deterministic report bytes.

## Schema evolution
Use ordered SQL migration files with a migrations table and advisory migration lock. The API and worker check schema compatibility at startup. Run migration upgrade tests against a previous fixture before altering a persisted state or trace version.

