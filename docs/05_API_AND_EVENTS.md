# 05 — API contracts and event format

Paths describe the target implementation. No endpoint is implemented in this planning package.

## Authentication
One local operator and one configured buyer exist. These are lab roles, not a signup system.

lab:init creates separate cryptographically random bootstrap/operator and buyer credentials in ignored local state. The operator exchanges its bootstrap code at POST /api/session for an HttpOnly, SameSite=Strict cookie. The deterministic buyer uses its private bearer credential. Store session/token hashes in Postgres. Persist signing/session configuration across service restarts.

For local HTTP, cookies are confined to loopback; if TLS is introduced, Secure cookies are required. The public static replay contains no credentials, login route, or live API.

Browser mutation routes validate Origin against the local UI origin, use JSON bodies, reject cross-origin requests, and validate Host. CLI requests use the private bearer credential. Rate-limit bootstrap attempts. Never expose the buyer private key to the dashboard.

## Routes

| Method and route | Role | Request | Result |
| --- | --- | --- | --- |
| GET /api/health | Loopback probe | None | Service state and payment mode; no secrets |
| POST /api/session | Local bootstrap | bootstrap code | HttpOnly operator session |
| DELETE /api/session | Operator | None | Revoke current session |
| POST /api/runs | Operator | Fixed fixture and selected supported mode | New run, or 409 active_run_exists |
| GET /api/runs/:runId | Operator/buyer | None | Safe run summary and counters |
| POST /api/orders | Buyer | Idempotency-Key header and fixed job input | 201 intent, 200 existing, 409 mismatch |
| POST /api/orders/:id/purchase | Buyer | Original input binding; optional PAYMENT-SIGNATURE | 402 challenge, 202 admitted/pending, 200 completed recovery, or typed rejection |
| GET /api/orders/:id | Buyer/operator | None | Payment and execution states; public error code |
| GET /api/orders/:id/result | Buyer/operator | None | 200 canonical report, 202 pending, or typed failure |
| GET /api/runs/:id/events?afterSeq=N | Operator (M5) | `Last-Event-ID` header (wins) or `afterSeq` | `text/event-stream`: `id: <seq>`, `event: timeline`, `data:` the display projection; 400 malformed cursor, 404 unknown run |
| GET /api/dashboard?runId= | Operator (M5) | Optional run id (else active, else latest run) | One REPEATABLE READ snapshot of committed state with `cursor` = highest committed seq of the run |
| GET /api/runs/:id/export | Operator (M6) | None | 200 `fulfill402.trace.v1` file (below, ADR-066); 404 `not_found` for an unknown run **and** for every refused caller, identically; 422 `trace_too_large`; HEAD/other methods 405 |
| POST /api/runs/:id/buyer-events | Buyer | Allowlisted safe buyer diagnostic event | Append observed client telemetry; never authorize payment or admit work |
| POST /api/lab/runs/:id/scenarios/drop-response | Operator | `{}` | Arm F1 at after_admission_commit_before_http_response (202, or 409 `control_already_armed` / `run_not_active`) |
| POST /api/lab/runs/:id/scenarios/duplicate-purchase | Operator | `{}` | Arm F2: the buyer may claim exactly one duplicate submission |
| POST /api/lab/runs/:id/scenarios/crash-worker | Operator | `{}` or `{ "checkpoint": "worker_after_claim" \| "worker_before_result_commit" }` | Arm F3: the supervisor kills its child once it parks there |
| POST /api/lab/runs/:id/scenarios/restart-recover | Operator | `{}` | F4: the supervisor starts a new fixed child (refused while one runs) |
| POST /api/lab/runs/:id/checkpoints/:name/release | Operator | `{}` | Release the latest reached barrier once (200; a worker barrier's crash command is cancelled); otherwise 409 `checkpoint_already_released` / `checkpoint_not_reached` / `checkpoint_claimed_by_kill`, recorded |
| GET /api/lab/runs/:id/controls | Operator | None | Barriers, commands and recorded process exits for a headless runner |
| POST /api/lab/runs/:id/commands/duplicate-purchase/consume | Operator | `{}` | Consume the armed F2 control once before running the buyer (202, else 409 `control_not_armed`, recorded) |
| POST /api/lab/runs/:id/commands/purchase | Operator | `{}` | M5: instruct the local buyer to make the run's one purchase (202; 409 `control_already_armed` / `order_exists` / `run_not_active`, recorded) |
| GET /api/runs/:id/buyer-instruction | Buyer (lab only) | None | M5: `{ "purchase": { "commandId" } }` or `{ "purchase": null }`; read-only, no side effect; absent (404) when controls are off |

The `/api/lab` routes (M4, [ADR-052](M4_DECISIONS.md)) exist only when `LAB_CONTROLS_ENABLED` is set; otherwise they are 404. They are operator-only (the buyer bearer is refused on every one), accept only a loopback TCP peer, pass the Host and Origin checks, are JSON-only with the 16 KiB limit, take fixed bodies, and are never part of a replay. In the live dashboard (M5, ADR-059) they are named only by the lazily loaded `lab-controls` chunk, which recorded mode never requests. Accepted controls append `scenario.armed` / `scenario.applied`, refusals `scenario.refused`, and the supervisor's observed child exit `worker.process_exited`. The scenario routes signal the deterministic buyer through durable lab commands. They do not receive or expose its private key. Operator run creation is administrative setup, not a paid service. The buyer-events route accepts only its fixed diagnostic event types; client telemetry is not settlement proof and cannot change order/payment state. Buyer authorization counts come from its persisted journal and matching safe telemetry.

## Input contract
Only jobType=csv-report-v1 and datasetVersion=synthetic-sales-v1 are valid. Include the expected fixture hash from the run. Reject unknown fields, wrong fixture version, oversized bodies, missing keys, or invalid key syntax before returning payment requirements.

Canonical input hashing uses the shared deterministic serializer with explicit field names and ordering. A supplied different input with a previously used key returns idempotency_conflict; do not silently attach it to an old order.

The Idempotency-Key is an application lookup key, not authentication and not a payment proof.

## Paid request handling
The purchase URL is specific to the immutable order. Challenges use official v2 encoding and the immutable quote. Only the supported Base Sepolia option is advertised in real mode.

On successful confirmed admission return orderId, statusUrl, resultUrl, paymentState, executionState, and mode. Use SDK settlement response headers where the pinned SDK supports the 202 response contract; prove this at M0. Recovery reads return application status without charging again.

M0 result (ADR-020): the x402 v2 HTTP transport lists 200 for success and does not define 202. The 2.28.0 client decodes `PAYMENT-RESPONSE` regardless of status (`x402HTTPClient.processResponse` reports `settled` for a 202), so the 202 response carries `PAYMENT-RESPONSE` as an application choice. A recovery response for an already-settled order repeats the stored receipt; an unpaid request for an order that already has a payment returns its status, never a new `PAYMENT-REQUIRED`.

A still-unresolved request returns 202 with paymentState=UNRESOLVED and a retry/read hint, not another instruction to create a fresh authorization. A current terminal result is 200. HTTP status codes do not substitute for the separate payment state.

A completed result is the stored canonical bytes with `ETag: "sha256-<hex>"` and `Cache-Control: no-store`; a pending one is 202 `result_not_ready`; a failed paid job is 409 `execution_failed`. Reads do not write events (M3b, ADR-049).

Reject HEAD/OPTIONS for the purchase route without executing payment logic; browser preflight handling belongs outside the paid handler. GET status/result routes are free and authenticated.

## Errors

| Code | Meaning | Buyer action |
| --- | --- | --- |
| invalid_request | Fixed input contract violated | Fix request; no payment requested |
| idempotency_conflict | Same key, different input | Inspect original intent |
| payment_policy_rejected | Unexpected network/asset/recipient/amount | Stop before signing |
| authorization_bound_elsewhere | Existing signed identity belongs to another order | Stop; inspect binding |
| settlement_unresolved | Transfer outcome not established | Read/reconcile same order; do not re-sign |
| quote_expired | Unsubmitted intent cannot be newly paid | Explicitly start a new intent |
| execution_failed | Paid job exhausted retry policy | Inspect manual-resolution state |
| unauthorized | Missing/invalid local credential | Reauthenticate locally |
| result_not_ready | Work not completed | Poll the same order |
| unsupported_profile | Mainnet or unsupported configuration | Stop at startup |

## Event envelope
Trace schema version is fulfill402.trace.v1. Each event includes:
schemaVersion, runId, seq, timestamp, actor, eventType, entityType, entityId, correlationId, paymentMode, and safe data.

Amounts use atomic decimal strings with separate token/decimals metadata. Durations use integer milliseconds. Timestamps are UTC ISO strings. A simulated transaction is labeled simulatedReceiptId and never looks like a real chain hash.

Required event families:
- run.started, order.intent_created, challenge.issued;
- buyer.authorization_prepared, payment.submission_started;
- payment.simulated_settlement or payment.chain_confirmed;
- payment.unresolved, payment.reconciled, order.admitted;
- queue.notification_published;
- worker.attempt_claimed, worker.checkpoint_reached, worker.process_exited;
- worker.attempt_abandoned, worker.retry_started, worker.stale_completion_rejected;
- result.published, result.retrieved;
- scenario.armed, scenario.applied, run.completed.

Use actual observations only. A supervisor reports process exit; it does not invent an application error from inside a dead process.

## Stream and replay contract
Allocate per-run seq through the locked run row described in the architecture. Clients remember the last applied sequence and deduplicate by runId+seq. On reconnect, query committed rows greater than that cursor before tailing new events. No in-memory-only notification is authoritative.

Use fetch streaming for authenticated headers/cookie handling and AbortSignal; native EventSource cannot set arbitrary bearer headers. A snapshot cursor and event catch-up must not have a gap.

M5 (ADR-056, ADR-057): the stream and the snapshot are operator-only (the buyer bearer is refused with 401), behind the same Host and Origin guard as the other operator routes. The stream polls committed rows every 250 ms through `readEvents` and writes nothing from memory; a reconnect resumes strictly after `Last-Event-ID`. Every streamed event passes `toDisplayEvent` (`packages/contracts/src/dashboard.ts`): only the listed `DISPLAYABLE_EVENT_KEYS` with scalar values survive, the tripwire runs again, and the number of withheld fields is reported as `omittedFields`. The browser uses a fetch stream rather than `EventSource` so it controls `Last-Event-ID`, abort and the honest connection state. Shutdown ends every open stream before the server closes; a stream requested while shutting down is 503 `shutting_down`. Review round 1 (ADR-061, ADR-062): the operator instructs the buyer with `commands/purchase`; the buyer reads the instruction through its read-only route and purchases with its own journal; the API applies the instruction when it observes the buyer's order or payment request (`scenario.applied` with `control: "purchase"`, correlated to the order). After F1 destroys the socket, the API records `scenario.applied` with `control: "drop_response"` and `outcome: "response_dropped"`.

Export is a strict allowlist. Never export raw payment payload, signature, authorization header, bearer token, bootstrap code, cookie, environment variables, raw RPC URL, stack trace containing secrets, or filesystem paths. Hashes/addresses/transaction identifiers are public evidence in a real testnet trace only after review.

## Trace export (shipped in M6a, ADR-066)

`GET /api/runs/:id/export` is operator-only. No credential, the buyer bearer, a forged, expired or revoked session and a malformed id all receive the same 404 `{"error":"not_found"}` as an unknown run (same status, body and headers apart from `Date`); the principal is checked before the run is read. The response is `application/json; charset=utf-8`, `Cache-Control: no-store`, an attachment named `fulfill402-trace-<runId>.json`, and the bytes are compact JSON with a trailing newline. There is no export timestamp: the same committed state exports the same bytes.

```text
{ schemaVersion: "fulfill402.trace.v1", runId, paymentMode, simulated, runState, eventCount, lastSeq,
  events: [{ schemaVersion, runId, seq, timestamp, actor, eventType, entityType, entityId, correlationId,
             paymentMode, data, omittedFields }] }
```

- Events are the run's committed rows, read with the run row in one REPEATABLE READ snapshot, in seq order from 1 without gaps; an active run exports a consistent prefix.
- `data` passes `projectEventData`, the allowlist the live stream also uses (`EVENT_DATA_ALLOWLIST` = `DISPLAYABLE_EVENT_KEYS`). Only listed keys with `null`, boolean, safe-integer or plain-token (`[A-Za-z0-9_.:+-]{0,160}`) values survive, and the result passes the payload tripwire or is withheld entirely. `omittedFields` counts what was withheld. A field added to an event is not exported until the allowlist is changed.
- `simulated` is true exactly when `paymentMode` is `simulated`. A simulated trace is not chain evidence.
- The API validates its own output before sending. A trace over 5 MiB is 422 `trace_too_large`; any other validation failure is 500 `internal` and only the rule name is logged.
- `validateTrace` (`packages/contracts/src/trace.ts`) checks the size bound, the version on the file and on every event, the exact shape, unlisted data keys, references (no 32+ digit hex runs or `f402_` prefix), the file's run id on every event (and an expected run id when given), the payment mode, `seq === position`, `eventCount`/`lastSeq`, and finally scans the bytes for credential prefixes, Bearer values, URLs, backslashes, drive paths, PEM blocks and 64-digit hex runs. A rejection names its rule and location, never a value.
- `pnpm trace:validate -- PATH [--run RUN_ID]` runs the same validator on a file: exit 0 valid, 1 invalid (`invalid (<rule> at <location>)`), 2 usage or unreadable. `pnpm trace:export -- RUN_ID [--out PATH]` downloads the export from the running lab as the local operator (bootstrap code exchanged for a session that is then revoked), writes it under the ignored `.local/traces/` by default, and exits 0 written, 1 failed, 2 usage.

