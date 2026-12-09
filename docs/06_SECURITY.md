# 06 — Security and trust boundaries

## Threat model

This is a loopback lab for one trusted operator, with untrusted HTTP input and potentially unreliable processes/networks. Testnet funds only. It is not an audited payment gateway, custodial service, or hostile multi-tenant platform.

Protect buyer keys, session credentials, payment/order binding, stored results, and the host. An attacker knowing an order UUID or idempotency key must not obtain its result or mutate the lab.

## Trust boundaries and controls

| Boundary                    | Required control                                                           | Verification                                             |
| --------------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------- |
| Browser -> local API        | Local authentication, Origin and Host checks, JSON validation, size limits | Cross-origin, malformed body, unauthorized control tests |
| Buyer -> purchase endpoint  | Private buyer credential plus SDK payment validation                       | Payer/quote mismatch tests                               |
| Authorization -> order      | Immutable quote and unique authorization identity                          | Same authorization under another order/key rejected      |
| API -> facilitator/RPC      | Configured allowlisted endpoints, timeouts, supported-pair check           | Unsupported network/asset fails at startup               |
| Payment -> work             | Confirmed settlement and durable admission transaction                     | Verify-only and unresolved cases enqueue nothing         |
| Queue -> worker             | Retried pure job, current-generation finalization                          | Duplicate delivery and stale writer tests                |
| Worker -> host              | Fixed entrypoint; no arbitrary subprocess command                          | Negative command validation                              |
| Live trace -> public replay | Schema allowlist and secret scanning                                       | Seeded-secret export tests                               |
| CI -> secrets               | No testnet keys in public fork builds                                      | Workflow inspection                                      |
| Reset -> persistent data    | Explicit CLI reset with mode/outstanding-payment guard                     | Reset refuses ambiguous real payment state               |

## Known attacks on x402

Two 2026 papers study x402 deployments in general: arXiv:2605.11781, "Five Attacks on x402 Agentic Payment
Protocol" (Li, Wang and Wang, 12 May 2026), and "When HTTP 402 Meets the Blockchain: Risks on Emerging x402
Payments" (Wang, Yang, Chen, Ji and Payer, USENIX Security '26). The table maps each attack class to the control in
this repository that blocks it. It is a mapping, not an audit: none of these controls has been audited, and this
build is simulation-only (ADR-070).

| Attack class                                                                          | Source     | How it applies here                                                                                                     | Control in this repository                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Revert-grant: the resource is released before settlement is final                     | arXiv I-A  | This build creates no on-chain payment, so nothing can be reverted; the rule matters for the funded mode ADR-070 defers | Work starts only after a confirmed settlement is recorded in the admission transaction; there is no optimistic grant path (`AVAILABLE_PAYMENT_MODES` is `["simulated"]`)                                                         |
| Settlement preemption: an observer consumes a caller-unbound authorization            | arXiv I-B  | Same simulation boundary; the binding rule is what a funded mode would rely on                                          | One authorization is bound to one order, and a second use of it is rejected; the unique authorization identity is enforced in SQL (`packages/db/migrations/0001`-`0003`), not in prose                                           |
| Replay and idempotency: one payment reused for many grants                            | arXiv II   | The buyer's retry is the local form of this attack and it is expected behaviour                                         | One order per idempotency key (unique constraint), one canonical result row, and the buyer's journal so a retry finds the first order instead of minting a second (ADR-055)                                                      |
| Header and proxy confusion: a cache or proxy serves paid content or the wrong verdict | arXiv III  | The lab runs unproxied on loopback, and the controls refuse a port-mapped request (ADR-052)                             | Host check on every route except `/api/health`, `Origin` required on every cookie mutation, the TCP peer address checked and `X-Forwarded-For` never read (ADR-052); the replay is a separate static build that makes no request |
| Server selection: metadata gaming and Sybils steer the agent to an adversarial seller | arXiv IV   | Not reachable here                                                                                                      | One fixed seller, one fixed product and no discovery layer (`docs/01_PRODUCT.md`)                                                                                                                                                |
| Free shopping                                                                         | USENIX '26 | The same class as replay, at the facilitator                                                                            | Settlement is confirmed and committed with the admission before any work is queued; one order per idempotency key (ADR-055)                                                                                                      |
| Asset theft (facilitator-held funds)                                                  | USENIX '26 | Not applicable to this build                                                                                            | No facilitator credential, no wallet and no private key in the repository; the buyer's key never reaches the API (`SECURITY.md`, "Not present")                                                                                  |
| Service denial                                                                        | USENIX '26 | A paid job that cannot finish is the local shape of this attack                                                         | A paid failed job is left failed and recorded without a fake refund; attempts are bounded and the event log carries the record                                                                                                   |
| Gas abuse and sponsored settlement                                                    | USENIX '26 | Not applicable to this build                                                                                            | Payments come from the simulated adapter; no sponsored or relayed settlement path exists                                                                                                                                         |

Two limits keep this honest. Discovery-layer and server-selection attacks do not apply to a build with one fixed
seller and no catalogue. Asset-theft and gas-abuse classes concern facilitator-held funds and sponsor-paid
settlement, which this build does not have. Neither paper was reproduced here: the mapping is a reading of the
controls, and `docs/evidence/` records what has actually been run.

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

Security.md and release notes must identify the supported lab version and its testnet-only scope. Do not use an “audited” badge. Record known issues and dependency findings honestly.

## Real limitations

The local operator is trusted. A compromised host can read its test key. Two block confirmations do not equal irreversible finality. A signed report hash proves byte identity, not economic or factual correctness. No automatic refund mechanism or disaster recovery from destroyed storage is implemented.
