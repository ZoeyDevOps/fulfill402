# Security policy

Fulfill402 is a local educational resilience lab with simulated payments. It is not an audited wallet, a production payment service or a mainnet application. v0.1.0 is simulation-only: every payment in this repository comes from the simulated adapter, no funded Base Sepolia purchase has been made, and no verified-testnet, mainnet, audited or broad-compatibility claim is made (ADR-070).

## Supported versions

No version has been released. When the owner publishes v0.1.0, only the latest release receives fixes.

## What is exposed

The routes below are defined in `apps/api/src/app.ts`, `routes.ts`, `dashboard.ts`, `export.ts` and `lab.ts`; `app.ts` mounts the routers under `/api` and `/api/lab`. Every route except `/api/health` (both `GET`, which reads readiness, and `HEAD`, which returns the same headers with no body) and the built dashboard files is Host-checked against the configured loopback origin. A mutation needs a JSON body and the local `Origin`, unless it carries the buyer bearer. The one read-only lab route, `GET /api/lab/runs/:runId/controls`, is the only lab surface that accepts an absent `Origin`; every lab mutation refuses one.

| Surface | Caller | Notes |
| --- | --- | --- |
| `GET` or `HEAD` `/api/health` | anyone who can reach the port | Readiness probe with no authentication and no Host check (`app.ts`); `HEAD` returns the same status and headers with no body, and every other method answers `405` with `Allow: GET, HEAD`. |
| The built dashboard files | anyone who can reach the port | Static files; a client route gets the app shell. They hold no credential and no data. |
| `POST /api/session` | operator, with the local operator code | Exchanges the code for an `HttpOnly`, `SameSite=Strict` session cookie scoped to `/api`; five attempts per minute per process, then `429`. |
| `DELETE /api/session` | operator session, local `Origin` | Revokes the caller's session cookie. |
| `POST /api/runs` | operator session | Fixed body (`paymentMode: "simulated"`, the bundled fixture hash); at most one ACTIVE run. |
| `GET /api/runs/:runId` | operator session or buyer bearer | The run's identity, payment mode and state. |
| `GET /api/runs/:runId/buyer-instruction` | buyer bearer | Lab builds only: the buyer's read-only view of the pending purchase instruction. |
| `POST /api/orders` | buyer bearer, `Idempotency-Key` | The fixed order input. |
| `POST /api/orders/:id/purchase` | buyer bearer | Simulated payment only: `AVAILABLE_PAYMENT_MODES` is `["simulated"]`. |
| `GET /api/orders/:id` | operator session or buyer bearer | Order and payment state. |
| `GET /api/orders/:id/result` | operator session or buyer bearer | The report; `202` while it is not ready, otherwise the exact stored bytes with their `SHA-256` validator. |
| `GET /api/dashboard` | operator session | One `REPEATABLE READ` snapshot of committed state, with its event cursor. |
| `GET /api/runs/:runId/events` | operator session | SSE framing over a plain GET, resumed from `Last-Event-ID`, polled from the database. |
| `GET /api/runs/:runId/export` | operator session only | The sanitized `fulfill402.trace.v1` export. Every refusal is the unknown-run `404` (ADR-066), so a caller without the operator session learns nothing about a run. |
| `POST /api/lab/runs/:runId/commands/purchase` | operator session, loopback peer, and the local `Origin` header — a mutation without it is refused (403) | Arms the local buyer's one purchase instruction. |
| `POST /api/lab/runs/:runId/scenarios/drop-response` | operator session, loopback peer, and the local `Origin` header — a mutation without it is refused (403) | F1: drops the HTTP response after committed admission. |
| `POST /api/lab/runs/:runId/scenarios/duplicate-purchase` | operator session, loopback peer, and the local `Origin` header — a mutation without it is refused (403) | F2: arms the duplicate submission of one journaled authorization. |
| `POST /api/lab/runs/:runId/scenarios/crash-worker` | operator session, loopback peer, and the local `Origin` header — a mutation without it is refused (403) | F3: kills the supervising worker's own parked child at a fixed checkpoint. |
| `POST /api/lab/runs/:runId/scenarios/restart-recover` | operator session, loopback peer, and the local `Origin` header — a mutation without it is refused (403) | F4: restarts the worker through the same fixed entrypoint. |
| `POST /api/lab/runs/:runId/checkpoints/:name/release` | operator session, loopback peer, and the local `Origin` header — a mutation without it is refused (403) | Releases one persisted barrier; a second release is refused and recorded. |
| `POST /api/lab/runs/:runId/commands/duplicate-purchase/consume` | operator session, loopback peer, and the local `Origin` header — a mutation without it is refused (403) | Consumes the armed F2 control once. |
| `GET /api/lab/runs/:runId/controls` | operator session, loopback peer, and an `Origin` header that is absent or equal to the local origin — the one route that tolerates an absent header, because it reads and changes nothing | Read-only barriers, commands and recorded process exits for a headless runner. |

`/api/lab/*` is mounted only when `LAB_CONTROLS_ENABLED` is set; without it those paths do not exist (`404`, like any unknown `/api` path). The lab router checks the TCP peer address of the connection itself — `X-Forwarded-For` is never read — and refuses anything that is not loopback (`403`), then requires the operator session on every route, and the local `Origin` on every mutation; the read-only controls route is the only one that tolerates an absent header. Request bodies are fixed shapes naming a run and one control; none carries a command, PID, path, URL or user-supplied code (ADR-052). The buyer bearer credential is refused on every lab route.

The static replay is a separate build: it replays five recorded simulated traces, revalidated at build time and in the browser. It makes no API, payment or RPC request, and it contains no lab controls.

The optional `RECONCILER_RPC_URL_FILE` names a read-only JSON-RPC reader that is used only for open real-mode payments. The endpoint is read from a secret file, validated and never logged. This build cannot create a real-mode payment, so the reader is exercised only by the reconciliation tests.

`compose.yaml` publishes the API on `127.0.0.1` only. No service mounts the Docker socket, runs as a privileged container, or accepts commands.

## Not present

No funded wallet, no private key, no mainnet configuration, no facilitator credential and no deployed service.

## Reporting a vulnerability

Do not use real customer data or production funds. Keep keys, signed payment payloads, tokens, cookies and private RPC URLs out of issues, screenshots, logs and replay assets.

Once the repository is public, use GitHub's "Report a vulnerability" route under the repository's Security tab. Private vulnerability reporting is an owner action and is not enabled yet; until it is, do not publish secret-bearing traces in an ordinary issue.

See [docs/06_SECURITY.md](docs/06_SECURITY.md) for the threat model and [docs/04_PAYMENTS_AND_RECOVERY.md](docs/04_PAYMENTS_AND_RECOVERY.md) for the exact guarantees and limitations.
