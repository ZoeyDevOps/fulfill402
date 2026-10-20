# M0 compatibility evidence

**Milestone:** M0 (F402-001, F402-002, F402-003) · **Source run:** 19 October 2026 · **Source revision:** `f603eab` · **Base revision:** `eca5c03` (bootstrap)
**Review status:** Both findings from the initial `b18d752` review were resolved in `f603eab` (§10). Independent review reproduced all 63 tests against the pinned Postgres image. Owner acceptance and integration are pending.

This file records what was actually run. Machine-readable observations from the latest run are in [`m0/sdk.json`](m0/sdk.json), [`m0/boundary.json`](m0/boundary.json), and [`m0/queue.json`](m0/queue.json). They are built to hold counts, states, reasons, versions, and timings. The recorder (`spikes/m0/src/evidence.ts`) does not check what values mean: it enforces plain JSON with identifier field names and short strings, and rejects the secret formats this spike handles (§10.2). It is a tripwire for those formats, not general secret detection.

## Gate summary

| Gate item | Result | Evidence |
| --- | --- | --- |
| Node 24 and a real Postgres 17 server | **Passed** — Node 24.22.0; Postgres 17.11 (`SHOW server_version` = `17.11`) | §1 |
| Exact pins and lockfile | **Passed** — `pnpm install --frozen-lockfile` reproduces the graph | §2 |
| Official imports compile | **Passed** — `pnpm typecheck` (TypeScript 7.0.2 strict) | §3, §4 |
| v2 challenge encode/decode, authorization creation | **Passed** (official SDK; no network needed) | §4.1–4.2 |
| Separate verify and settle, receipt/header handling, 202, retry behavior | **Passed with a stubbed chain** — official facilitator code; chain reads/writes are a local stub | §4.3–4.5 |
| Supported-pair check | **Passed against a loopback official facilitator**; **blocked** against x402.org | §4.3, §7 |
| Durable binding before dispatch, admission only after confirmed settlement, no automatic fresh authorization | **Passed** against Postgres 17.11 (stubbed chain) | §5 |
| Protected same-order recovery (buyer credential checked before any order lookup; orders scoped to the buyer) | **Passed** after review round 1; the original `b18d752` spike had no credential check (review finding 1) | §5, §10.1 |
| pg-boss process death, expiry/redelivery, retries, attempt identity, conditional and stale completion | **Passed** against Postgres 17.11 with real child processes; recovery measured | §6 |
| Base Sepolia asset, decimals, scheme, facilitator, RPC from primary sources | **Partially verified** — official x402 SDK/docs/spec and Base docs sources; on-chain reads and Circle's own listing **blocked** | §7 |
| Funded Base Sepolia settlement | **Blocked** — no funded test wallet in the session, and the facilitator/RPC hosts are denied by the network policy | §8 |
| Container path (`postgres:17.11` image) | **Passed in independent container review** — the suite ran against the exact image digest; the original Linux cloud run used native Postgres because Docker was unavailable. Compose and native Windows remain unverified | §1, §10, §11 |

Nothing in §4–§5 is chain evidence. The `StubChain` (`spikes/m0/src/chain-stub.ts`) implements the official `FacilitatorEvmSigner` interface, keeps a local set of consumed EIP-3009 nonces, and returns zero-padded synthetic transaction hashes. Signature recovery, requirement checks, receipt and Transfer-event validation, retries, and HTTP wire handling are the unmodified SDK code.

## 1. Environment actually used
- Linux cloud container: Ubuntu 24.04.5 LTS, Linux 6.18.44 x86_64, 4 vCPU, 16 GB RAM.
- Preinstalled and **not** used as evidence: Node 22.22.0, Postgres 16.15 client/server, Docker CLI 29.8.2 with no daemon.
- **Node 24.22.0** (LTS "Krypton", released 2026-10-14): downloaded from nodejs.org; `SHASUMS256.txt` signature verified with `gpgv` against `nodejs/release-keys` (`481637f8`, active keyring; good signature from Richard Lau, key `C82FA3AE1CBEDC6BE46B9360C43CEC45C17AB93C`); tarball SHA-256 matched. npm 11.19.1 and Corepack 0.36.0 bundled.
- **pnpm 12.14.0** through Corepack from the `packageManager` field.
- **Postgres 17.11**: built from `postgres/postgres` tag `REL_17_11` (commit `083ac033419f690758508e08c1736089384bbee8`, "Stamp 17.11.") with `--with-openssl --with-icu --with-readline`, gcc 13.3.0. `flex` and `libicu-dev` were added from the Ubuntu archive. The cluster runs as the `postgres` OS user, listens only on `127.0.0.1:54317`, uses SCRAM for TCP, and has a dedicated role and database `fulfill402_m0`. `scripts/m0/postgres17-native.sh` reproduces this; its build path was re-run from a fresh clone into a second prefix and produced the same version and commit. Stop/start retained data (row counts identical before and after).
- **Docker**: starting `dockerd` was refused by the session's permission policy. The official image index digest was resolved from Docker Hub without pulling: `postgres:17.11` and `postgres:17` → `sha256:2d2b8998d31037bf721cfdf764d76ba74171b4fab3431b7f72c27c56ddbdf9e3` (2026-10-19). The container path was untested in that cloud session; independent review subsequently reproduced the suite against that exact image digest (§10).
- Network policy: reachable — registry.npmjs.org, nodejs.org, Docker Hub, archive.ubuntu.com, raw.githubusercontent.com, GitHub git transport. Denied — x402.org, docs.x402.org, sepolia.base.org, base-sepolia-rpc.publicnode.com, base-sepolia.drpc.org, sepolia.basescan.org, base-sepolia.blockscout.com, api.cdp.coinbase.com, docs.base.org, developers.circle.com, apt.postgresql.org, www.postgresql.org.

## 2. Exact versions and sources
| Package | Version | Source / integrity |
| --- | --- | --- |
| @x402/core, @x402/evm, @x402/fetch, @x402/express | 2.28.0 (published 2026-09-29, SLSA provenance attestation) | x402-foundation/x402 tags `npm-@x402/{core,evm,fetch,express}@v2.28.0` → commit `6b6ee91fee027b540faabcb25774e73851006c3b`; @x402/core `sha512-Da/7zKxC…kaDkig==` |
| viem | 2.57.7 (2026-10-14) | `sha512-x3UqqrcQ…O5C/nRw==`; satisfies @x402/evm `^2.48.11` |
| pg | 8.23.1 (2026-09-30) | gitHead `0980cefebe0ae461da8883703be049fe13ca96cf` |
| pg-boss | 12.38.0 (2026-10-13) | gitHead `2c1005b744952360e999c2000e155a1bfebb8951`; `sha512-felA3fyP…a3oKpfSCg==` |
| express | 5.3.0 | gitHead `cf6722bf89a86905281d9160b6482e08166b5ef0` |
| typescript | 7.0.2 (2026-07-08) | gitHead `2bd066d87f5bafd315be9f40889d0a60b9e58e0b` |
| vitest / vite | 5.0.5 / 8.3.4 | Vite is a required Vitest peer |
| @types/node, @types/pg, @types/express | 24.19.2, 8.23.1, 5.0.6 | |
| zod (transitive, via x402) | 3.25.76 | |

The install added 168 packages. One copy each of @x402/core, viem, pg, and pg-boss is installed. `@x402/express` declares `@x402/paywall` as an optional peer; it was not installed. License inventory: [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md).

Source trees read: x402 `typescript/packages/{core,mechanisms/evm,http/express,http/fetch}`, `specs/transports-v2/http.md`, `specs/schemes/exact/scheme_exact_evm.md`, `docs/` (all at `6b6ee91f`); installed `pg-boss/dist` (`types.d.ts`, `manager.js`, `boss.js`, `plans.js`); base/docs `3fbf6a90`; circlefin/stablecoin-evm `fc85788b`.

## 3. Reproduce
```bash
# Linux cloud session (see docs/ENVIRONMENT_SETUP.md for Node 24 installation)
scripts/m0/postgres17-native.sh build && scripts/m0/postgres17-native.sh init
set -a; . .local/m0-postgres.env; set +a          # DATABASE_URL for the isolated cluster
pnpm install --frozen-lockfile
pnpm m0:check                                     # typecheck, m0:guard, m0:sdk, m0:boundary, m0:queue
M0_EVIDENCE_DIR=$PWD/docs/evidence/m0 pnpm m0:check   # also rewrite the JSON evidence
```
Any Postgres 17 server works through `DATABASE_URL`; the suites refuse to run on another major version. The spikes create and drop only the `m0_boundary`, `m0_queue`, and `m0_pgboss` schemas. The `postgres:17.11` image (digest above) was not tried in the Linux cloud run because the Docker daemon could not be started; Independent review confirmed running the suites against it (§10). Docker Compose and native Windows remain untried.

Original run at `b18d752` (2026-10-19 12:09–12:12 UTC, Node 24.22.0, pnpm 12.14.0): `pnpm install --frozen-lockfile` → "Lockfile is up to date", exit 0; `pnpm m0:check` → typecheck clean, `m0:sdk` 17/17 passed (2.96 s), `m0:boundary` 9/9 passed (2.83 s), `m0:queue` 6/6 passed (155.39 s), exit 0. After that run, the SDK test recording chain calls during settle was corrected to reset its call log first (it had included the preceding verify's reads); `m0:sdk` was re-run (17/17) and `m0/sdk.json` regenerated at 2026-10-19T12:14:16.756Z. Earlier runs in the session also passed; the boundary suite was run three consecutive times with identical results. One earlier queue run failed because the test expected a duplicate delivery on a specific worker while both workers were polling; the test now accepts either worker, and the behavior itself was correct in that run.

The review-round-1 runs are in §10.4.

Stricter library check (documentation only): `pnpm --filter @fulfill402/spike-m0 exec tsc --noEmit -p tsconfig.json --skipLibCheck false --lib es2024,dom` reports exactly five TS2724 errors, all in pg-boss's internal declarations (`manager.d.ts` ×2, `notifier.d.ts`, `timekeeper.d.ts` ×2: `ResolvedConstructorOptions` is not exported from `types.d.ts`). The same defect is present in pg-boss 12.35.1, 12.36.0, and 12.37.1. x402, viem, pg, and express declarations check cleanly with the DOM lib.

## 4. x402 SDK 2.28.0 findings (`pnpm m0:sdk`)
Imports and signatures used:

| Import | Members used |
| --- | --- |
| `@x402/core/server` | `x402ResourceServer`: `register(network, scheme)`, `initialize()`, `getSupportedKind(2, network, scheme)`, `buildPaymentRequirements(ResourceConfig)`, `createPaymentRequiredResponse(requirements, resourceInfo, error)`, `findMatchingRequirements(accepts, payload)`, `verifyPayment(payload, requirements)`, `settlePayment(payload, requirements)`, hooks `onBeforeVerify/onAfterVerify/onBeforeSettle/onAfterSettle/onSettleFailure` |
| `@x402/core/http` | `HTTPFacilitatorClient({ url, timeoutMs })`, `encodePaymentRequiredHeader`, `decodePaymentSignatureHeader`, `encodePaymentResponseHeader`, `decodePaymentResponseHeader`, `FacilitatorTimeoutError` |
| `@x402/core/client` | `x402Client`: `register`, `createPaymentPayload(PaymentRequired)`, `onAfterPaymentCreation`; `x402HTTPClient`: `getPaymentRequiredResponse(getHeader)`, `encodePaymentSignatureHeader(payload)`, `getPaymentSettleResponse(getHeader)`, `processResponse(Response)` |
| `@x402/core/facilitator` | `x402Facilitator`: `register(networks, scheme)`, `getSupported()`, `verify`, `settle` (loopback stand-in for x402.org only) |
| `@x402/evm`, `@x402/evm/exact/{server,client,facilitator}` | `toClientEvmSigner(account)`, `FacilitatorEvmSigner` type, `ExactEvmScheme` |
| `@x402/fetch`, `@x402/express` | `wrapFetchWithPayment(fetch, client)`, `paymentMiddleware(routes, server)` — observed, not adopted |
| `viem`, `viem/accounts` | `verifyTypedData`, `getAddress`, `isAddress`; `generatePrivateKey`, `privateKeyToAccount` (throwaway in-memory keys, never logged, no funds) |

### 4.1 Challenge
`createPaymentRequiredResponse` + `encodePaymentRequiredHeader` produce base64 JSON with keys `accepts, error, resource, x402Version` (`x402Version: 2`); each accept has `amount, asset, extra, maxTimeoutSeconds, network, payTo, scheme` with `extra = { name: "USDC", version: "2" }`. The exact/EIP-3009 default flow (`authorization`) puts no `paymentFlow` key on the wire. `x402HTTPClient.getPaymentRequiredResponse` decodes it to an identical object. A dollar price `"$0.01"` on `eip155:84532` resolves through the SDK default table to amount `10000` of `0x036CbD53842c5426634e7929541eC2318f3dCF7e`.

### 4.2 Authorization
`x402Client.createPaymentPayload` returns `{ accepted, extensions, payload, resource, x402Version }` with `payload.authorization = { from, to, value, validAfter, validBefore, nonce }` and a 65-byte signature. Observed: `validAfter = "0"`, `validBefore = signing time + maxTimeoutSeconds` (120 s here), a random 32-byte nonce per call. Two calls produce two different nonces: each call is a new authorization. viem's `verifyTypedData` independently confirms an EIP-712 `TransferWithAuthorization` signature over `{ name: "USDC", version: "2", chainId: 84532, verifyingContract: USDC }`. The client signer was a local viem account with no RPC client. `encodePaymentSignatureHeader` returns only `PAYMENT-SIGNATURE`.

### 4.3 Supported pair, verify, settle
- `initialize()` loads `/supported` through `HTTPFacilitatorClient`; `getSupportedKind(2, "eip155:84532", "exact")` is defined and mainnet is not. A server registered for `eip155:8453` refuses `buildPaymentRequirements` ("Facilitator does not support exact on eip155:8453"); an unreachable facilitator makes `initialize()` throw. These are the startup fail-closed checks.
- `verifyPayment` sends only `/verify`; hooks fire `beforeVerify, afterVerify`; chain calls are `getCode` ×3 and a `transferWithAuthorization` simulation read; nothing is submitted. Rejections observed: other recipient → `invalid_exact_evm_recipient_mismatch`; altered `from` → `invalid_exact_evm_signature`; `validBefore` within 6 s → `invalid_exact_evm_payload_authorization_valid_before`. `findMatchingRequirements` rejects a different amount.
- `settlePayment` is a separate call: `/settle`, hooks `beforeSettle, afterSettle`, chain calls `getCode` ×2 (re-verification without simulation, the SDK default `simulateInSettle: false`) → `writeContract(transferWithAuthorization)` → `waitForTransactionReceipt`, then Transfer-event validation. The response keys are `network, payer, success, transaction`.

### 4.4 Receipt and 202
`encodePaymentResponseHeader(settleResponse)` on a 202 response is decoded by `x402HTTPClient.processResponse` as `status: 202, paymentStatus: "settled"`. The v2 HTTP transport spec lists only 200 for success and contains no 202 semantics (searched specs, docs, and core/express/fetch source); 202 is an application choice (ADR-020).

### 4.5 Retries and ambiguous outcomes
- Receipt wait failure: the facilitator returns `success: false, errorReason: "settlement_pending"` with the broadcast hash; `x402ResourceServer` retries settle exactly once with the identical payload; the facilitator's in-memory `PendingSettlementStore` reconciles instead of rebroadcasting. Observed: 2 `/settle` requests, 1 broadcast, 2 receipt waits, result returned (not thrown), hooks `beforeSettle, settleFailure`.
- `HTTPFacilitatorClient` timeout (2 s client, facilitator answered after 3 s): `settlePayment` throws `FacilitatorTimeoutError` (`operation: "settle"`) although the stub chain recorded the transfer.
- Settling an already consumed authorization again returns `success: false, errorReason: "invalid_exact_evm_nonce_already_used"` with no second transfer.

### 4.6 Convenience wrappers
- `@x402/fetch` `wrapFetchWithPayment`: passes a 202 through after one authorization; when the paid response is dropped it throws `TypeError` and does not return the payload it created; calling it again produced a second authorization with a different nonce (server saw 2 distinct nonces); a 402 answer to the paid request is returned without retrying, and the next call signs again; an unpaid request answered with a recovered 202 status signs nothing.
- `@x402/express` `paymentMiddleware`: observed order `beforeVerify, afterVerify, handler, beforeSettle, afterSettle`; the handler ran while the authorization was still unconsumed. With a failing broadcast the order was `beforeVerify, afterVerify, handler, beforeSettle, settleFailure`, the client got 402, and the handler's side effect had already happened.

Conclusion (ADR-017): use `x402ResourceServer` and the header encoders directly; the buyer creates one payload, journals it, and sends it with plain `fetch`.

## 5. Integration seam (`pnpm m0:boundary`, Postgres 17.11)
`spikes/m0/src/boundary-coordinator.ts` is the smallest seam that satisfies docs/04 around the official calls:

```
POST /orders/:id/purchase
  Authorization: Bearer f402_buyer_<64 hex>, checked against SHA-256 digests in Postgres before anything else;
    missing, malformed, unknown -> 401 {"error":"unauthorized"}, identical for every order id; no order read
    (a path with malformed percent-encoding fails in Express routing first -> 400 {"error":"invalid_request"}, with or without a credential)
  order lookup is scoped to that buyer: another buyer's order or a bad id -> 404, same as a missing order
  no PAYMENT-SIGNATURE: AWAITING_PAYMENT -> 402 from the immutable requirement snapshot; otherwise 202 status (never a new challenge)
  PAYMENT-SIGNATURE:
    decode -> findMatchingRequirements(snapshot); claimed payer must equal orders.payer (the order's expected wallet), else 403
    lookup (network, asset, payer, nonce): bound here + same fingerprint -> 202 current state, no facilitator call
                                           bound elsewhere -> 409 authorization_bound_elsewhere
    verifyPayment -> verified payer must equal orders.payer
    T2  BEGIN; lock order; insert payment SUBMITTING (UNIQUE identity); order PAYMENT_PENDING; COMMIT
    settlePayment (outside any transaction)
    success -> T3 BEGIN; lock order; payment SETTLED (conditional on SUBMITTING); order QUEUED; outbox row; COMMIT -> 202 + PAYMENT-RESPONSE
    anything else -> payment UNRESOLVED (+ hash if any); order PAYMENT_UNRESOLVED; 202 paymentState UNRESOLVED; no outbox
```

| Check | Observed |
| --- | --- |
| Challenge from an existing intent | 402; order stays `AWAITING_PAYMENT` |
| Missing, malformed, or wrong credential (9 variants × settled, unpaid, nonexistent, and malformed order ids × with and without the journaled `PAYMENT-SIGNATURE`) | 72 requests, all `401 {"error":"unauthorized"}` with `WWW-Authenticate: Bearer`, no `PAYMENT-RESPONSE`, no `PAYMENT-REQUIRED`; a malformed percent-encoded path gives `400 {"error":"invalid_request"}` with no, a wrong, or the right credential; 0 order lookups, 0 facilitator requests, settled order unchanged. The same buyer then recovered with its credential and journaled authorization: 202 with receipt, status read 202 without a challenge, 1 `/settle` in total, 1 authorization, 1 outbox row |
| Another authenticated buyer | Status read, resend of the owner's authorization, a random order id, and a malformed id all `404 {"error":"not_found"}` with no receipt or challenge; the owner's authorization submitted to that buyer's own unpaid order gets `403 {"error":"unexpected_payer"}` before any binding lookup; 0 facilitator requests; that buyer's own unpaid order still gets 402. The owner then recovers with its credential and journaled authorization: 202 with receipt, status read 202 without a challenge, 0 new `/settle`, 1 authorization, 1 payment, 1 outbox row |
| Ordering | `verified, binding_committed, settle_dispatched, settle_confirmed, admission_committed, response:SETTLED`. When `/settle` arrived, a separate DB connection already saw the payment `SUBMITTING` and 0 outbox rows. Final: `QUEUED / SETTLED`, 1 payment, 1 outbox row. Buyer journal file mode `0600`. |
| F1 shape (response dropped after admission commit) | First attempt `TypeError`; resending the journaled header → 202 with the stored receipt; unpaid status read → 202, no `PAYMENT-REQUIRED`; 1 `/settle`, 1 authorization, 1 outbox row |
| F2 shape, natural timing | 202/202; the reported states depend on timing (`SETTLED`/`SUBMITTING` or `SETTLED`/`SETTLED` across runs); 1 `/settle`, 1 broadcast, 1 outbox row |
| F2 shape, forced race (both requests held after verify) | both verified, one bound, the other took the `lost_binding_race` path; 202/202; 1 `/settle`, 1 broadcast, 1 outbox row |
| Same authorization against another order with identical requirements | SDK `findMatchingRequirements` matches (resource URL is not compared); application returns 409 `authorization_bound_elsewhere` with no facilitator request; order B untouched |
| `settlement_pending` | 202 `UNRESOLVED`, hash kept, `PAYMENT_UNRESOLVED`, 0 outbox; resend and status read → 202 `UNRESOLVED`, no challenge, 0 additional `/settle`; 1 authorization |
| Facilitator timeout | `UNRESOLVED` with `error_code = FacilitatorTimeoutError`, no hash, 0 outbox, while the stub chain shows the transfer happened |
| Crash after binding, before dispatch | First attempt `TypeError`; resend → 202 `SUBMITTING`, 0 `/settle`, authorization unconsumed, 0 outbox |

The credential gate is a spike-level stand-in for the lab:init buyer credential in docs/05 (one bearer token per buyer principal, only its SHA-256 stored); sessions, roles, expiry, the operator cookie, and Origin/Host checks remain later-milestone work. Every request in §5, including the F1/F2 and unresolved cases, carries the buyer credential. Recovery status reads go through a deliberately naive buyer that signs a fresh authorization whenever it sees `PAYMENT-REQUIRED` (the `@x402/fetch` behavior in §4.6), so "1 authorization" counts what such a buyer would have signed, not just what the script did.

The server persists identity, payee, amount, `validBefore`, and a SHA-256 fingerprint of the signed fields and signature, never the signature. No server-side pending store is needed by the SDK path; the facilitator's store lives in the facilitator. Resolving `SUBMITTING`/`UNRESOLVED` (chain scan, confirmation depth, re-dispatch of a resent payload) is M3 work; definitive negative evidence is an unused nonce at a confirmed block after `validBefore`.

## 6. pg-boss 12.38.0 (`pnpm m0:queue`, Postgres 17.11)
Worker children are started by `child_process.fork` of one fixed file (`spikes/m0/src/queue-worker-child.ts`, run by Node 24 type stripping, `execArgv: []`). Each child claims a domain generation in one transaction (lock order row, increment `current_generation`, mark older RUNNING attempts `ABANDONED`, insert the attempt with pg-boss `job.id`/`retryCount` and PID), reports `worker_after_claim`, and waits for the parent. Publication inserts the unique result only when the claimed generation is still current. A separate long-lived pg-boss instance in the test process (standing in for the API process) sends jobs and runs supervision; children run with `supervise: false, migrate: false, schedule: false`. Result bytes are the fixture `expected-report.json`, and the stored SHA-256 equals `fixtures/expected-report.sha256`.

Kill-to-redelivery (SIGKILL of the child holding the job → the next child's claim of the same job):

| Profile | Settings | Measured | ≤ 45 s |
| --- | --- | --- | --- |
| Tuned heartbeat (3 trials) | `heartbeatSeconds 10` (refresh 5 s), `expireInSeconds 60`, `retryLimit 2`, `retryDelay 1`, supervise/monitor 5 s, polling 0.5 s | 15.7 s, 14.4 s, 15.7 s | yes |
| Expiry only | `expireInSeconds 15`, no heartbeat, otherwise tuned | 20.7 s | yes |
| pg-boss default supervision | tuned queue, supervise/monitor 60 s (defaults) | 60.7 s | **no** |

These are the final review-round-1 run (§10.4, 2026-10-19 18:23–18:26 UTC). Earlier cloud runs measured 15.7, 14.2, 14.2, 20.8, 60.7 s; 15.7, 14.2, 14.2, 20.7, 60.8 s; and 15.7, 14.2, 13.7, 20.7, 60.7 s. Independent review measured 15.633, 14.130, 15.632 s tuned and 60.649 s default against the container image. Expiry and heartbeat-loss sweeps run in the supervisor's monitor pass (`boss.js #monitor`), gated by `monitorIntervalSeconds` and triggered every `superviseIntervalSeconds`, so those two settings dominate recovery time. Without a heartbeat a dead worker's job waits for `expireInSeconds` (default 900 s).

Other observations:
- Every trial: killed child exit `signal SIGKILL`, job `active` while the first child held it, same `job.id` across attempts, `retryCount` 0 → 1, domain generations 1 → 2, one result, final job state `completed`, attempts `ABANDONED` then `SUCCEEDED`.
- Stalled worker (SIGSTOP after claim): heartbeat loss → redelivered to a second child after 15.7 s (every run). After SIGCONT the stalled child's publication returned `stale_generation`; its pg-boss completion left the job `active` with `retryCount 1` (fenced); the current child then published and the job completed. A later duplicate delivery for the completed order was skipped (`already_completed`). One result row (generation 2); attempts `STALE`, `SUCCEEDED`; diagnostic `stale_completion_rejected@1`.
- Explicit API: `complete(queue, { id, retryCount: 0 })` while attempt 1 was active → `{ requested: 1, affected: 0 }`, job stays `active`; `complete(queue, id)` → `affected: 1`, job `completed`. (Evidence now records only these counts; the original file also held job ids.) `work()` completes with `{ id, retryCount }`. Never call `complete`/`fail` with a bare id from application code.
- Retry limit: three failing attempts (`retryCount` 0, 1, 2; generations 1–3) about 1.5 s apart (`retryDelay 1` plus polling), then job `failed`; no further deliveries in the next 2.5 s. The domain order stayed `RUNNING`: pg-boss does not update application state, so M3 must record execution failure, including for a final attempt that died.
- Not adopted: `work({ transactional: true })` would hold one transaction across the handler, conflicting with the short-transaction rule.

## 7. Base Sepolia metadata
| Item | Value | Primary source checked | Status |
| --- | --- | --- | --- |
| Network | CAIP-2 `eip155:84532`, chain ID 84532 | base/docs `docs/base-chain/quickstart/connecting-to-base.mdx` (`3fbf6a90`); x402 docs network table | Verified from source |
| Public RPC | `https://sepolia.base.org` (rate-limited, not for production) | Same Base docs page | Documented; **unreachable here** |
| Explorer | `https://sepolia.basescan.org` | Same | Documented; unreachable here |
| Asset | Test USDC `0x036CbD53842c5426634e7929541eC2318f3dCF7e`, 6 decimals, EIP-712 name `USDC`, version `2`, EIP-3009 | x402 `typescript/packages/mechanisms/evm/src/defaultAssets.ts`, `docs/core-concepts/network-and-token-support.mdx`, `specs/transports-v2/http.md` (414 occurrences across the repository's TypeScript, Go, Python, and Markdown files; EIP-55 checksum valid) | Verified from x402 sources; **not** from Circle's listing or an on-chain read |
| Conflicting source | base/docs `docs/build-on-base/accept-payments/call-a-paid-service.mdx` line 34 uses `0x036C…dCF7c`, which fails EIP-55 checksum validation | — | Treated as a documentation typo |
| Token contract interface | `transferWithAuthorization`, `authorizationState(authorizer, nonce)`, `event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)`, `version()` = "2" | circlefin/stablecoin-evm `contracts/v2/EIP3009.sol`, `FiatTokenV2_1.sol` (`fc85788b`) | Verified in source; deployment not linked to source here |
| Scheme | x402 v2 `exact`, asset transfer method `eip3009`, default flow `authorization` | x402 `exact/server/scheme.ts`, `specs/schemes/exact/scheme_exact_evm.md` | Verified |
| Facilitator | `https://x402.org/facilitator`, SDK default (`httpFacilitatorClient.ts`), supports `eip155:84532`, testnet only | x402 `docs/core-concepts/network-and-token-support.mdx`, `docs/core-concepts/facilitator.md` | Documented; **live `/supported` blocked** |
| Faucets | CDP faucet; Circle faucet (`faucet.circle.com`, Base Sepolia) | base/docs `network-faucets.mdx`, `get-started/get-funds.mdx` | Documented |
| Price | `10000` atomic = 0.01 test USDC | SDK conversion of `$0.01` | Verified |

Still to verify with network access (before any verified-testnet claim): `decimals()`, `name()`, `version()` and code at the asset address on Base Sepolia; the live x402.org `/supported` response; and Circle's own address listing.

## 8. Funded proof
**Blocked.** The session had no funded Base Sepolia wallet or credentials, and the network policy denied both the facilitator (`x402.org`) and every Base Sepolia RPC tried. No secret was requested. No real authorization was submitted anywhere; all signatures in M0 came from throwaway in-memory keys with no funds and were never written to disk except inside the boundary test's temporary journal directory, which the test deletes. M0 allows this deferral, but a funded settlement, its receipt and Transfer, and the settlement-success/DB-failure recovery remain required before M7 or any verified-testnet claim. Recommended path: an owner-local run with a dedicated low-value wallet, or a cloud environment whose network access allows the facilitator and an RPC host, with the signer kept out of the cloud session (docs/ENVIRONMENT_SETUP.md).

## 9. Remaining uncertainties
- On-chain asset metadata, live facilitator support, and funded settlement (above).
- Confirmation depth: a facilitator `success` means it saw a successful receipt; the two-block target needs an application RPC check, not yet exercised.
- Facilitator behavior differences: the loopback facilitator returns 200 for every settle result, like the official example facilitator; x402.org's status codes for failures were not observed. `HTTPFacilitatorClient` throws `SettleError` for non-2xx bodies with `success`, and the SDK retry also handles a thrown `settlement_pending`.
- Recovery timings are lab measurements from the Linux cloud container (three runs) and independent reproduction; they show the configuration can meet the target, not a guarantee. Each run has one default-supervision trial, whose phase relative to the 60 s monitor timer varies.
- Windows, Docker Compose, and the `postgres:17.11` image were not exercised in the Linux cloud run. Independent review confirmed running the suites against the image digest; Compose and native Windows remain unverified.
- The buyer credential gate is spike-level (§5); it does not test the later session system, Origin/Host checks, or rate limiting.
- The evidence guard rejects the formats listed in §10.2 and does not check what values mean. Other secrets can pass, especially short ones inside ordinary-looking strings, and hex split by separators (`ab:cd:…`, or 16-character groups joined by `-`). Evidence stays safe because it is built from counts and states, with the guard as a backstop.
- TypeScript 7 is new; the spike compiles, but editor and lint tooling for later milestones was not evaluated.
- pnpm 12 reported "Lockfile passes supply-chain policies" during the frozen install; its policy settings were left at defaults and not reviewed.

## 10. Review round 1 (independent review, against `b18d752`)
**Initial review reproduction (`b18d752`):** frozen install and `pnpm m0:check` with Node 24.22.0, pnpm 12.14.0, and PostgreSQL 17.11 from the recorded `postgres:17.11` image digest; typecheck and all 32 tests passed (SDK 17, boundary 9, queue 6); tuned kill-to-reclaim 15.633, 14.130, 15.632 s; default supervision 60.649 s; the five pg-boss TS2724 declaration errors reproduced. The corrected candidate's 63-test run is recorded separately in §11. Funded Base Sepolia evidence stays deferred.

### 10.1 Finding 1 — unauthenticated same-order recovery
**Observed by independent review:** against a settled order, a request without `Authorization` and one with an invalid bearer value both returned 202, `paymentState: SETTLED`, and `PAYMENT-RESPONSE`.

**Cause:** the spike had no buyer principal. Knowing the order UUID was enough to read status and receipt, fetch a challenge, or submit a payment, and the 202/402 versus 404 answers revealed which order ids existed.

**Fix (`spikes/m0/src/boundary-coordinator.ts`):**
- A route middleware runs before any order access. It accepts only `Bearer f402_buyer_<64 hex>` (scheme case-insensitive, token exact), looks up the token's SHA-256 in `m0_boundary.buyer_credentials`, and answers every failure with the same `401 {"error":"unauthorized"}`.
- Orders carry `buyer_id` (principal) and `payer` (expected wallet) separately. The lookup is `WHERE id = $1 AND buyer_id = $2`, so another buyer's order or a malformed id gets the same 404 as a missing order.
- A payment whose claimed payer is not the order's expected wallet is refused with 403 before the binding lookup or any facilitator call, so one buyer cannot probe another buyer's bindings. The signed payer is still checked after verification.
- A generic error handler replaces Express's default, which returns stack traces outside production. Errors that carry a 4xx status, such as malformed percent-encoding rejected during routing, become `400 {"error":"invalid_request"}`; anything else becomes `500 {"error":"internal"}`.
- The gate covers the purchase route as a whole: challenge, status, receipt, verify, bind, and settle.

**Tests (`test/boundary.test.ts`, 11 cases, all authenticated):** the two new cases are tabulated in §5. Recovery status reads use a naive buyer that signs a fresh authorization when challenged, so the one-authorization assertions can fail. F1, F2, the forced race, unresolved, timeout, and crash cases keep their original one-authorization, one-settlement, and one-outbox assertions.

**Mutation checks** (each a scratch edit of the coordinator, restored byte for byte, run against Postgres 17.11):
- Credential check and owner scoping removed (the reviewed behavior) → both new tests fail.
- Owner scoping removed → the other-buyer test fails.
- Order read before the credential check → the rejection test fails (order lookups > 0).
- Server re-challenges an order that already has a payment → four tests fail. With the test's `PAYMENT-REQUIRED` and status assertions also removed, the same four still fail on the authorization count (2 ≠ 1).
- Payer pre-check removed → the other-buyer test fails (409 instead of 403).
- Every error answered 500 → the rejection test fails on the malformed-encoding case.

### 10.2 Finding 2 — evidence guard accepted private-key-shaped values
**Observed by independent review:** `0x` plus 64 hex digits passed `record()` and `flush()`, because the hex rule started at 128 digits.

**Cause:** the guard was a two-pattern denylist sized for 65-byte signatures and long base64. It also:
- did not check object keys;
- walked arrays without checking what `JSON.stringify` would write;
- accepted non-plain objects;
- validated after creating the output directory;
- had no rule for URL credentials, PEM blocks, or Bearer values.

**Fix (`spikes/m0/src/evidence.ts`):**
- **Shape enforced:**
  - plain JSON only: finite numbers, booleans, null, strings, plain dense arrays with no extra own properties (so no own `toJSON`, holes, or subclasses), and plain objects, nested at most 12 deep, so no cycles;
  - identifier field names (camelCase or snake_case, at most four digits);
  - strings of at most 160 characters without control or invisible characters.
- **Rejected regardless of content:**
  - hex runs of 32+ digits (private keys, nonces, hashes, signatures, addresses);
  - the `f402_buyer_` token prefix;
  - `Bearer` values;
  - URLs with `user:password@`;
  - PEM headers;
  - full encoded x402 headers, through the length limit.
- **Heuristics:**
  - base64-like runs: 24+ characters mixing digits and letters, or 32+ characters, unless they are lowercase snake/kebab identifiers;
  - byte arrays: 16+ integers all in 0–255, such as `Array.from(buffer)` or a Buffer's JSON form.
- **Exceptions:** exact public constants (Base Sepolia USDC) are allowlisted.
- **Names:** check names and suite names are validated too.
- **Write path:** `flush()` checks the live document and then the exact serialized text before creating any directory or file, and writes that text.
- **Errors** name the path and rule, never the value. A rejected field name appears as `<field>`, and the root is the fixed word `document`.
- **Not checked:** whether values are counts or states. Hex split by separators also passes (§9).

**Tests (`test/evidence.test.ts`, run by `pnpm m0:guard`, 29 tests, fixed dummy values only):**
- **Forbidden values:** 19, each tested top-level and nested in objects and arrays. Each asserts the expected rule and that the value is absent from the message. They cover:
  - private-key-shaped hex: 0x, bare, uppercase, embedded in prose, and with a zero-width space;
  - a signature, a nonce, and a non-allowlisted address;
  - PAYMENT-SIGNATURE, PAYMENT-REQUIRED, and PAYMENT-RESPONSE headers built with the SDK encoders from dummy payloads, plus a 100-character header prefix;
  - the buyer token and its prefix, and Bearer values;
  - an opaque base64url token;
  - a database URL with a dummy password, and a PEM header.
- **Further cases:**
  - field names: secret-shaped and non-identifier;
  - non-plain arrays: an own `toJSON`, an `Array` subclass with `toJSON`, and a sparse array;
  - key bytes as a number array and as Buffer JSON;
  - non-JSON values: `Buffer`, `Uint8Array`, `Date`, `Map`, NaN, Infinity, undefined, bigint, a function, and a cyclic object;
  - a value mutated after `record()`, and a getter that turns secret only on the serialization read: `flush()` refuses both and writes nothing;
  - unsafe suite names;
  - acceptance of ordinary counts, states, reason codes, versions, timestamps, timings, and the USDC constant;
  - acceptance of the committed `docs/evidence/m0/*.json`;
  - record/flush behavior.

**Mutation checks** (scratch edits of the guard, restored byte for byte):
- **Only the two original patterns:** 15 of the 19 forbidden values are accepted, so their tests fail with "expected to throw". The accepted values are all the private-key-, nonce-, address-, token-, Bearer-, credential-URL-, PEM-, and base64-shaped ones. The signature and the three full encoded headers are still rejected, which is what the original guard caught. This reproduces the original defect.
- **Hex threshold set back to 128 digits, other rules kept:** the private-key-, nonce-, address-, and token-shaped values are still rejected, by the base64-like heuristic or the token rule. Their tests fail only because the asserted rule name changes. This shows the rule assertions pin the deterministic hex rule; it is not a reproduction of the original defect. An earlier draft of this section described it as one, which was wrong.
- **Serialized-output check removed:** the getter test fails.
- **Dense/plain array check removed:** the non-JSON test fails.

**Evidence recording changes:**
- `sdk.json` lists packages as `name@version`, read from each installed package's manifest instead of string literals.
- `queue.json` records pg-boss command responses as `requested`/`affected` counts instead of objects containing job ids.
- `boundary.json` captures rejection-phase values before the positive recovery, and records the new other-buyer observations.

### 10.3 Adversarial review of this correction
Before committing, a additional review ran over the uncommitted correction: four read-only reviewers (credential gate, evidence guard, tests, docs and scope), each followed by a skeptic verifier that tried to refute its findings. It reported 17 findings; verifiers confirmed 13 as real. All 17 were addressed:
- **Confirmed and fixed:**
  - the malformed-encoding 500;
  - the stale "order's buyer" wording in §5;
  - array `toJSON`/subclass bypass of the serialized output;
  - suite names echoed in errors;
  - summaries that claimed the recorder enforces a counts/states shape;
  - a one-authorization assertion that could never fail;
  - the mutation-check claim above;
  - container-path statements that ignored the independent review's run;
  - HANDOFF overstating the other-buyer test's recovery coverage (assertions added);
  - the HANDOFF M0 entry's delivered revision;
  - a stale HANDOFF timing caveat.
- **Rejected by verifiers but fixed because they were cheap and in the same spirit:**
  - the cross-buyer binding probe (payer pre-check);
  - byte-array encodings (heuristic, and split hex documented as a gap);
  - a rejection-phase value read after recovery;
  - hardcoded package versions in `sdk.json`.

### 10.4 Runs in this round
- **Host restart before the round:** the cloud container had restarted (disk retained). `scripts/m0/postgres17-native.sh start` reported a leftover `postmaster.pid` ("another server might be running"), started the server anyway, and the cluster came back with its data (row counts unchanged).
- **Typechecks:** `pnpm typecheck` was clean after each change.
- **First evidence regeneration** (17:51–17:54 UTC, before the adversarial review): `m0:sdk` 17/17, `m0:boundary` 11/11, `m0:queue` 6/6, and `m0:guard` 27/27.
- **Earlier defect:** the first version of the new rejection test recorded `orderLookupsDuringRejections` after the positive recovery, so the evidence said 2 while the assertion said 0. The rejection-phase values are now captured before recovery.
- **After the review fixes:** `m0:guard` 29/29, `m0:boundary` 11/11, `m0:sdk` 17/17, and the mutation checks in §10.1 and §10.2.
- **Final run** (2026-10-19 18:23–18:26 UTC; Node 24.22.0, pnpm 12.14.0, Postgres 17.11 native; `M0_EVIDENCE_DIR=docs/evidence/m0`):
  - `pnpm install --frozen-lockfile` → "Lockfile is up to date", exit 0.
  - `pnpm m0:check` → exit 0: typecheck clean; `m0:guard` 29/29 (0.24 s); `m0:sdk` 17/17 (2.57 s); `m0:boundary` 11/11 (2.78 s); `m0:queue` 6/6 (156.29 s). That is 63 tests.
  - `m0:guard` was then rerun against the freshly written evidence files: 29/29.
  - The committed `docs/evidence/m0/*.json` come from this run. Their boundary observations are stubbed-chain observations, not funded or chain evidence.

## 11. Integration candidate validation
The integration candidate retains the executable spike, tests, lockfile, native database script, and recorded observations from `f603eab` byte for byte. Only the root package description and milestone documentation differ. See [current M0 status](../../M0_STATUS.md) and [integration validation](m0-integration.md) for the final candidate checks. The original source-run observations above are retained with their original dates; they are not measurements from the integration run.
