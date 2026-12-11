# 06 — Security and trust boundaries

## Threat model

This is a loopback lab for one trusted operator, with untrusted HTTP input and potentially unreliable processes/networks. Simulation only: every payment comes from the simulated adapter, and there is no wallet or funded testnet purchase (ADR-070). It is not an audited payment gateway, custodial service, or hostile multi-tenant platform.

Protect buyer keys, session credentials, payment/order binding, stored results, and the host. An attacker knowing an order UUID or idempotency key must not obtain its result or mutate the lab.

## Trust boundaries and controls

| Boundary                    | Required control                                                                                                                                                                                                                                                                                 | Verification                                               |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| Browser -> local API        | Local authentication, Origin and Host checks, JSON validation, size limits                                                                                                                                                                                                                       | Cross-origin, malformed body, unauthorized control tests   |
| Buyer -> purchase endpoint  | Private buyer credential plus SDK payment validation                                                                                                                                                                                                                                             | Payer/quote mismatch tests                                 |
| Authorization -> order      | Immutable quote and unique authorization identity                                                                                                                                                                                                                                                | Same authorization under another order/key rejected        |
| API -> facilitator/RPC      | Deferred under ADR-070: the default simulator contacts no facilitator; the optional read-only reader is wired into the reconciler when configured and is limited to persisted real-mode reconciliation (`apps/api/src/main.ts`, `apps/api/src/reconciler.ts`, ADR-050 in `docs/M3_DECISIONS.md`) | No funded mode exists; the simulator never uses the reader |
| Payment -> work             | Confirmed settlement and durable admission transaction                                                                                                                                                                                                                                           | Verify-only and unresolved cases enqueue nothing           |
| Queue -> worker             | Retried pure job, current-generation finalization                                                                                                                                                                                                                                                | Duplicate delivery and stale writer tests                  |
| Worker -> host              | Fixed entrypoint; no arbitrary subprocess command                                                                                                                                                                                                                                                | Negative command validation                                |
| Live trace -> public replay | Schema allowlist and secret scanning                                                                                                                                                                                                                                                             | Seeded-secret export tests                                 |
| CI -> secrets               | No testnet keys in public fork builds                                                                                                                                                                                                                                                            | Workflow inspection                                        |
| Reset -> persistent data    | Explicit CLI reset with mode/outstanding-payment guard                                                                                                                                                                                                                                           | Reset refuses ambiguous real payment state                 |

## Known attacks on x402

Mapping, not an audit: none of these controls has been audited, and this build is simulation-only (ADR-070,
`docs/M7_DECISIONS.md`), with no production-readiness or mainnet claim. Sources: arXiv:2605.11781, "Five Attacks
on x402 Agentic Payment Protocol" (Li, Wang and Wang, 12 May 2026), and "When HTTP 402 Meets the Blockchain"
(Wang, Yang, Chen, Ji and Payer, USENIX Security '26). Each row is blocked here, not applicable, or handled as a
recorded failure.

| Attack                                                                                | Source     | How it applies here                                                                                                                        | Control in this repository                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Revert-grant: the resource is released before settlement is final                     | I-A        | No chain-side settlement exists, so nothing can be reverted                                                                                | Work is queued only after the simulated settlement succeeds and admission commits (`apps/api/src/purchase.ts`); `AVAILABLE_PAYMENT_MODES` is `["simulated"]`                                                                                                                                                                                                                                                                              |
| Settlement preemption: a caller-unbound authorization is consumed on chain            | I-B        | Not reachable: no chain-side settlement and no facilitator                                                                                 | Out of scope for a simulated build. A separate application control bounds what can be credited: one authorization identity to one order; cross-order reuse and a changed fingerprint are rejected, and an identical retry recovers the same order (`apps/api/src/purchase.ts`, `0001_foundation.sql`)                                                                                                                                     |
| Replay and idempotency: one payment reused for many grants | II | The buyer's retry is the local form, and it is expected | One order per `(run_id, buyer_id, idempotency_key)` (`orders_idempotency`, `0001_foundation.sql`), one canonical result row from the current generation (worker fence, `apps/worker/src/executor.ts`, ADR-054 in `docs/M4_DECISIONS.md`). A retry on the same order recovers that order; the same authorization on a different order is rejected (`apps/api/src/purchase.ts:310`-`313`, and the authorization uniqueness index at `packages/db/migrations/0001_foundation.sql:265`); the 402 challenge may be reissued, the binding is what is single-use, and only the current generation can publish its result |
| Header and proxy confusion: a cache or proxy serves paid content or the wrong verdict | III | Unproxied local deployment; every published service binds loopback (`compose.yaml`); the Vite dev server proxies `/api` on the same origin | Host guard on the protected routers (`apps/api/src/app.ts`); `Origin` on the session bootstrap and on cookie mutations, with the buyer bearer excepted and a mismatch rejected first (`apps/api/src/auth.ts:122`-`134`); the lab router checks the TCP peer and never reads `X-Forwarded-For` (`apps/api/src/lab.ts:32`, `:64`; ADR-052 in `docs/M4_DECISIONS.md`); `Cache-Control: no-store` on protected routes; replay traces pass the export allowlist and closed reference shapes (ADR-066, ADR-068, `docs/M6_DECISIONS.md`) |
| Server selection: metadata gaming and Sybils steer the agent to an adversarial seller | IV         | Not applicable: one fixed seller, one fixed product, no discovery layer                                                                    | No metadata is consulted, so there is no selection decision to game (`docs/01_PRODUCT.md`)                                                                                                                                                                                                                                                                                                                                                |
| Free shopping                                                                         | USENIX '26 | Not present as a facilitator defect; the local analogue is the admission gate                                                              | The simulated settlement succeeds before the transaction that admits the order and writes the outbox (`apps/api/src/purchase.ts`)                                                                                                                                                                                                                                                                                                         |
| Asset theft (facilitator-held funds)                                                  | USENIX '26 | Not applicable: no facilitator holds funds                                                                                                 | No wallet, private key or facilitator credential in the repository, and the buyer's key never reaches the API                                                                                                                                                                                                                                                                                                                             |
| Service denial                                                                        | USENIX '26 | Facilitator denial is outside the simulated path; the local analogue is a paid job that cannot finish                                      | Recorded failure, not prevented: the job is left failed without a fake refund, with bounded attempts and the event log as the record                                                                                                                                                                                                                                                                                                      |
| Gas abuse and sponsored settlement                                                    | USENIX '26 | Not applicable: no sponsored or relayed settlement                                                                                         | Payments come from the simulated adapter                                                                                                                                                                                                                                                                                                                                                                                                  |

Three things keep this honest: server selection does not apply because there is no discovery layer to game; asset
theft and gas abuse need a facilitator this build does not have, and service denial is a failure the lab records
rather than prevents. Neither paper was reproduced here. None of the controls above has been audited, and this
document makes no audit, production-readiness or mainnet claim (ADR-070); what has actually been run is recorded
under `docs/evidence/`.

## Local configuration

- Bind published services to 127.0.0.1; do not publish Postgres to the internet.
- Vite development uses a same-origin /api proxy; production local mode serves built UI from Express.
- Create credentials with the OS RNG. Avoid default shared passwords or hardcoded live keys.
- Store .env and .local state outside Git. Restrict permissions where supported; document Windows ACL differences.
- Never use a frontend VITE\_ variable for keys or control credentials.
- Keep the Base Sepolia private key in the buyer process only. The API knows the configured buyer address, not its private key.
- Treat raw signed authorization payloads as sensitive until unusable. Do not log or export them.
- A local lab API token controls the demo; it never substitutes for a real payment.

## Real payment policy

Check exact chain ID, token contract, decimals, amount, payTo, payer, scheme, and request origin. Validate supported scheme/network through the chosen facilitator at startup.

No automatic chain switch, production fallback, price increase, Permit2 approval, or newly generated authorization on ambiguous retry. Fail closed when configuration says testnet but challenge says mainnet.

Do not use a client-chosen payment identifier as proof of ownership, request binding, or replay prevention. Signed EIP-3009 fields do not themselves bind arbitrary HTTP bodies; Fulfill402's durable server reservation binds the validated authorization identity to an immutable order.

## Failure controls

Controls are authenticated, local-only, and active only in a lab-enabled runtime. The static replay does not bundle control endpoints or runtime secrets.

Use a supervisor that can start/stop only the compiled report-worker child. Communicate through fixed durable command enums and named checkpoints. Do not mount /var/run/docker.sock, run privileged containers, or accept a shell command/PID/path from an HTTP request.

A real testnet scenario must not expose repeated purchases as a free playground to strangers. Only the authenticated local operator can start or mutate it.

## Data limits

The fixture is generated synthetic sales data, licensed with the project. No customer data, uploads, external URLs, URL-based webhooks, or arbitrary code. Validate row types and report byte limits even for bundled input.

Parameterized SQL only. No raw SQL created from request input. Keep database transactions short and bounded. Run the application with an application role after migrations; the migration role can own pg-boss schema setup.

## Disclosure and logs

Use safe error codes publicly. Redact before logging, not only before export. Security reports use GitHub private vulnerability reporting once enabled. Do not invent a support email.

Security.md and release notes must identify the supported lab version and its simulation-only scope (ADR-070). Do not use an “audited” badge. Record known issues and dependency findings honestly.

## Real limitations

The local operator is trusted. A compromised host can read its test key. Two block confirmations do not equal irreversible finality. A signed report hash proves byte identity, not economic or factual correctness. No automatic refund mechanism or disaster recovery from destroyed storage is implemented.
