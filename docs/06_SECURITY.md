# 06 — Security and trust boundaries

## Threat model
This is a loopback lab for one trusted operator, with untrusted HTTP input and potentially unreliable processes/networks. Testnet funds only. It is not an audited payment gateway, custodial service, or hostile multi-tenant platform.

Protect buyer keys, session credentials, payment/order binding, stored results, and the host. An attacker knowing an order UUID or idempotency key must not obtain its result or mutate the lab.

## Trust boundaries and controls

| Boundary | Required control | Verification |
| --- | --- | --- |
| Browser -> local API | Local authentication, Origin and Host checks, JSON validation, size limits | Cross-origin, malformed body, unauthorized control tests |
| Buyer -> purchase endpoint | Private buyer credential plus SDK payment validation | Payer/quote mismatch tests |
| Authorization -> order | Immutable quote and unique authorization identity | Same authorization under another order/key rejected |
| API -> facilitator/RPC | Configured allowlisted endpoints, timeouts, supported-pair check | Unsupported network/asset fails at startup |
| Payment -> work | Confirmed settlement and durable admission transaction | Verify-only and unresolved cases enqueue nothing |
| Queue -> worker | Retried pure job, current-generation finalization | Duplicate delivery and stale writer tests |
| Worker -> host | Fixed entrypoint; no arbitrary subprocess command | Negative command validation |
| Live trace -> public replay | Schema allowlist and secret scanning | Seeded-secret export tests |
| CI -> secrets | No testnet keys in public fork builds | Workflow inspection |
| Reset -> persistent data | Explicit CLI reset with mode/outstanding-payment guard | Reset refuses ambiguous real payment state |

## Local configuration
- Bind published services to 127.0.0.1; do not publish Postgres to the internet.
- Vite development uses a same-origin /api proxy; production local mode serves built UI from Express.
- Create credentials with the OS RNG. Avoid default shared passwords or hardcoded live keys.
- Store .env and .local state outside Git. Restrict permissions where supported; document Windows ACL differences.
- Never use a frontend VITE_ variable for keys or control credentials.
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

