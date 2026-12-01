# 02 — Technical architecture

## Topology

```mermaid
flowchart TD
    UI["Local dashboard"] --> API["Express API"]
    BUYER["Deterministic buyer"] --> API
    API --> PG["Postgres: domain, outbox, events"]
    API --> PAY["Payment adapter"]
    PAY --> SIM["Simulated boundary"]
    PAY --> SDK["Official SDK and testnet facilitator"]
    SDK --> CHAIN["Base Sepolia RPC"]
    PG --> DISPATCH["Outbox dispatcher"]
    DISPATCH --> QUEUE["pg-boss in Postgres"]
    QUEUE --> WORKER["Report worker child"]
    WORKER --> PG
    SUP["Worker supervisor"] --> WORKER
    API --> CTRL["Durable lab commands"]
    CTRL --> SUP
```

The settlement reconciler is a small background module hosted in the API process. The outbox dispatcher and the exhaustion sweeper run in the worker host (`apps/worker/src/main.ts`, ADR-046): while that host is down, admitted orders are not dispatched. The worker supervisor and worker child share a container but are separate OS processes. A separate deterministic-buyer container waits for fixed durable lab commands and retains its private journal. Headless tests can run the same client as a CLI with the daemon disabled; never run both buyers concurrently. No additional service framework is needed.

The static replay is built separately. It reads only sanitized JSON trace files; it never contacts the API, facilitator, RPC, database, or supervisor.

The simulator keeps a separate simulated_settlements journal in Postgres and commits its synthetic outcome independently before application admission. This survives API restart and models the external-success/local-write gap without claiming a real blockchain transaction.

## Stack

See [TOOLKIT.md](TOOLKIT.md). Postgres supplies application persistence and pg-boss queue persistence. node-postgres keeps SQL boundaries visible. React renders the UI; it does not implement payment correctness.

## Component responsibilities

| Component         | Owns                                                                           | Does not own                     |
| ----------------- | ------------------------------------------------------------------------------ | -------------------------------- |
| Buyer             | Intent key, input, persisted authorization journal, bounded recovery           | Server truth or direct DB access |
| API               | Validation, order identity, quote binding, payment coordination, result access | Report computation               |
| Payment adapter   | Typed verification/settlement/reconciliation boundary                          | Order or queue side effects      |
| Reconciler        | Unknown outcome investigation and idempotent paid admission                    | Fresh payment authorizations     |
| Outbox dispatcher | Eventual queue notification after committed admission                          | Exactly-once queue delivery      |
| Worker            | Deterministic compute and conditional finalization                             | Payment settlement               |
| Supervisor        | Fixed child start/kill/restart at checkpoints                                  | Host/container administration    |
| Event reader      | Committed ordered event feed                                                   | Business transitions             |
| Public replay     | Read-only rendering of allowlisted evidence                                    | Active demonstrations            |

## Purchase sequence

```mermaid
sequenceDiagram
    participant B as Buyer
    participant A as API
    participant D as Postgres
    participant F as Payment boundary
    participant W as Worker
    B->>A: Create intent with stable key and input
    A->>D: Commit order, quote, intent event
    A-->>B: Order ID and purchase URL
    B->>A: Purchase without payment
    A-->>B: 402 and SDK payment requirements
    B->>B: Persist one authorization before dispatch
    B->>A: Same purchase with signed payment
    A->>D: Commit payment binding and submission state
    A->>F: Verify and settle through official adapter
    F-->>A: Confirmed or unresolved outcome
    A->>D: Confirmed payment, admission outbox, events
    A-->>B: 202 and recoverable order reference
    D-->>W: Queue notification via dispatcher
    W->>D: Claim attempt and publish canonical result
    B->>A: Authorized status and result reads
    A-->>B: Same stored report
```

This is a conceptual sequence, not a claim that the chain and Postgres share a transaction.

## Five atomic boundaries

1. Create order + immutable quote + intent event.
2. Bind the SDK-validated authorization identity to its order before settlement dispatch.
3. Confirm payment + mark paid admission + insert outbox notification + append events.
4. Claim a new worker generation + create attempt record + append event.
5. Conditionally insert the unique result + complete order + append result event.

All are short Postgres transactions. Facilitator calls, RPC reads, file parsing, delays, queue publication, and HTTP streaming occur outside them.

## Why an outbox

A crash can occur after marking an order paid but before queue publication. Committing an outbox row with paid admission leaves a durable work notification. The dispatcher retries publication after restart.

Publication can repeat if it crashes after pg-boss accepts a message but before marking the outbox row delivered. That is acceptable: worker/result idempotency remains authoritative.

## Why Postgres result storage

The only report is small. Keeping canonical report bytes, their hash, and the completed state in one database transaction avoids an extra object-store commit gap. External file/object storage is out of v1.

## Event ordering

A bare BIGSERIAL cursor can skip a row when IDs are allocated in one order and transactions commit in another. Avoid that bug.

Every domain mutation for a run locks its demo_runs row first, then affected domain rows. The run row allocates increasing event sequence numbers inside that same transaction. Transactions for that run therefore publish events in commit order. The single-run scope makes this deliberate serialization acceptable.

Lock order is always run -> order -> payment/attempt/outbox/result -> events. No network or queue call holds these locks. The event reader resumes with run_id and after_seq.

## Startup and restart

API validates profile, migrations and configuration, and starts the settlement reconciler. It does not check the expected chain or facilitator support at startup, and it does not scan undispatched admissions: the worker host scans the outbox. pg-boss resumes eligible queued work. The worker supervisor starts only the fixed worker entry point. The buyer reloads its existing journal instead of making a new intent.

A restart uses the same Postgres and buyer-state volumes. Removing volumes is a separate destructive reset and cannot count as recovery.

## Operating assumptions

A single trusted operator runs the local lab. Postgres persists and returns committed writes. RPC evidence is available or payment state remains unresolved. Third-party side effects are absent: the report job is pure computation. No guarantees survive destruction of the database or buyer journal.
