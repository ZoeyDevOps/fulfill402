# M1 toolkit and command contract

**Historical record.** This page documents the M1 foundation as it was contracted. Where a command, script or exit code differs in the v0.1.0 tree, this page records M1; the current commands are the root `package.json` scripts listed in the README.

This is the command contract for the M1 foundation: workspace, persistence, deterministic report and local lab wrappers. It extends the [M0 toolkit](M0_TOOLKIT.md), whose stack, pins and measured queue settings still apply. Decisions behind it are in [M1 decisions](M1_DECISIONS.md); what was actually run is in [M1 evidence](evidence/m1/README.md).

M1 has no purchase, payment, queue execution, scenario, dashboard timeline or replay behavior. The API answers its health probe and serves a status page; the buyer reports that purchasing is not implemented.

## Requirements

- Node.js 24.22.0 (`.node-version`; `engines.node` is `>=24.22.0 <25`) and pnpm 12.14.0 through Corepack (`packageManager`).
- Integration tests: a disposable PostgreSQL 17 server and `F402_TEST_ADMIN_URL`, a connection URL for a role with CREATEDB and CREATEROLE that is a member of `pg_signal_backend`. Each test creates and drops its own database and roles. Never point it at a server with data you care about.
- The local lab: Docker with Compose v2.20 or newer and a Linux-container backend.

One way to create the test role, as a superuser on a disposable server (keep the URL in an ignored file such as `.local/m1-test-admin.env`):

```sql
CREATE ROLE f402_test_admin LOGIN CREATEDB CREATEROLE PASSWORD 'choose-a-local-value';
GRANT pg_signal_backend TO f402_test_admin;
```

## Commands implemented at M1

| Command                             | Behavior                                                                                                                                                                                                                                                                                                                       |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm install --frozen-lockfile`    | Reproduce the pinned dependency graph                                                                                                                                                                                                                                                                                          |
| `pnpm typecheck`                    | Strict typecheck of every workspace package (including the M0 spike)                                                                                                                                                                                                                                                           |
| `pnpm build`                        | Typecheck, then build the dashboard into `apps/web/dist`; services run from source (ADR-023)                                                                                                                                                                                                                                   |
| `pnpm test`                         | Unit and process tests that need no database (contracts, report, runtime, db, api, buyer, web, lab scripts). They include the buyer lock's multi-process interleavings and, outside Windows, a rehearsal of the Dockerfile stages (ADR-033), which needs a Git checkout and runs frozen pnpm installs in a temporary directory |
| `pnpm test:integration`             | Real PostgreSQL 17 tests for migrations, roles, constraints, events, API and worker startup; needs `F402_TEST_ADMIN_URL` and a prior `pnpm build`                                                                                                                                                                              |
| `pnpm m1:check`                     | `build`, `test` and `test:integration` in order                                                                                                                                                                                                                                                                                |
| `pnpm db:migrate`                   | The schema step (provision roles, migrate, install queue schema, grant runtime access, verify as the runtime role); configured by the variables below. Compose runs it as the `migrate` service                                                                                                                                |
| `pnpm lab:init`                     | Create missing `.local/lab/compose.env`, credentials under `.local/lab/secrets/`, and `.local/buyer/`; never overwrites, never prints a value                                                                                                                                                                                  |
| `pnpm lab:doctor`                   | Check Node, pnpm, the profile, local files and permissions, Docker, Compose, the resolved Compose model, the loopback port and retained volumes; fixed messages only                                                                                                                                                           |
| `pnpm lab:up [--headless]`          | Run the doctor, build and start the lab, wait for Compose health checks and then the API's own health probe; `--headless` leaves the buyer daemon stopped                                                                                                                                                                      |
| `pnpm lab:down`                     | Stop and remove containers and the network; volumes and `.local` are always kept (`-v` is refused)                                                                                                                                                                                                                             |
| `pnpm lab:buyer <status\|purchase>` | Run the buyer client once in Compose on the daemon's state volume (use with `--headless`)                                                                                                                                                                                                                                      |
| `pnpm m0:*`                         | Unchanged M0 compatibility suites                                                                                                                                                                                                                                                                                              |

Set `M1_EVIDENCE_DIR` to write sanitized JSON observations from the tests; ordinary runs write nothing.

Wrappers run fixed programs with fixed argument vectors through `child_process.spawn` without a shell. `lab:doctor` uses only Node built-ins, so it runs before dependencies are installed.

## Workspace

| Path                                          | Contents                                                                                                                                                                   |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/contracts`                          | Constants, configuration parsing, health and event contracts, safe error codes, payload guard (browser-safe; `./evidence` is Node-only)                                    |
| `packages/report`                             | Strict CSV parser, canonical JSON, csv-report-v1 generator, SHA-256                                                                                                        |
| `packages/db`                                 | `migrations/*.sql`, migration runner, role provisioning, runtime access policy, pg-boss setup and check, run transactions, event reader; `./testing` for integration tests |
| `packages/runtime`                            | Server-only: configuration with secret files, redacting logger, fixture check, service lifecycle; `./testing` for process tests                                            |
| `apps/api`                                    | Express: `GET /api/health` and the built dashboard                                                                                                                         |
| `apps/worker`                                 | Supervisor and the fixed idle child (`src/child.ts`); health check script                                                                                                  |
| `apps/buyer`                                  | CLI and daemon (`status`, `purchase`, `daemon`, `healthcheck`)                                                                                                             |
| `apps/web`                                    | React 19 status page built with Vite                                                                                                                                       |
| `scripts/lab`                                 | `init`, `doctor`, `up`, `down`, `buyer` wrappers                                                                                                                           |
| `compose.yaml`, `Dockerfile`, `.dockerignore` | Local lab definition and its single image                                                                                                                                  |

## Exact pins added at M1

| Component                      | Pin                                                                                                  |
| ------------------------------ | ---------------------------------------------------------------------------------------------------- |
| react, react-dom               | 19.3.1                                                                                               |
| @types/react, @types/react-dom | 19.3.0                                                                                               |
| zod                            | 4.6.7                                                                                                |
| pino                           | 10.4.0                                                                                               |
| Node image                     | `node:24.22.0-bookworm-slim@sha256:a5f4366e834695d5f363b920c104953a535d3a9864d1bdf74566a0ebe01daee5` |

All M0 pins are unchanged.

## Configuration

Services read environment variables; secrets come only from files named by `*_FILE` variables. Errors name the variable, never its value. Any variable whose name contains `PRIVATE_KEY`, `MNEMONIC`, `SEED_PHRASE` or `SIGNER` stops the API, worker, migration step and (simulated) buyer.

| Variable                                                                                                                                  | Used by              | Meaning                                                                                                                                                                                     |
| ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PAYMENTS_MODE`                                                                                                                           | all services         | `simulated` (default). `base-sepolia` is refused until M2; any other value, including mainnet names, is refused                                                                             |
| `BASE_SEPOLIA_RPC_URL`, `TESTNET_FACILITATOR_URL`, `FACILITATOR_URL`, `X402_FACILITATOR_URL`                                              | all services         | Refused in simulated mode                                                                                                                                                                   |
| `RECONCILER_RPC_URL_FILE`                                                                                                                 | api                  | Optional (M3b): a secret file with an http(s) JSON-RPC endpoint for read-only reconciliation of real payments; never logged; unset in the lab. Authorized as ADR-050 (docs/M3_DECISIONS.md) |
| `LOG_LEVEL`                                                                                                                               | all services         | `fatal`, `error`, `warn`, `info` (default) or `debug`                                                                                                                                       |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD_FILE`                                                                            | api, worker          | Runtime-role connection                                                                                                                                                                     |
| `DB_ADMIN_USER`, `DB_ADMIN_PASSWORD_FILE`, `DB_MIGRATOR_USER`, `DB_MIGRATOR_PASSWORD_FILE`, `DB_RUNTIME_USER`, `DB_RUNTIME_PASSWORD_FILE` | migration step       | Three distinct roles on the same database                                                                                                                                                   |
| `API_HOST`, `API_PORT`                                                                                                                    | api                  | Bind address (`127.0.0.1` default; `0.0.0.0` only inside the container) and port (3000)                                                                                                     |
| `WEB_DIST_DIR`, `FIXTURE_DIR`                                                                                                             | api                  | Optional absolute overrides; the API refuses to start without the built dashboard or with a changed fixture                                                                                 |
| `WORKER_STATUS_FILE`                                                                                                                      | worker               | Absolute path of the status file its health check reads                                                                                                                                     |
| `BUYER_STATE_DIR`, `BUYER_API_BASE_URL`                                                                                                   | buyer                | Absolute state directory; API origin limited to `api` or loopback                                                                                                                           |
| `F402_LOCAL_DIR`                                                                                                                          | lab scripts, Compose | Absolute location of local state instead of `.local`                                                                                                                                        |

## Local lab layout

- `postgres`: `postgres:17.11` by digest, named volume `pgdata`, no published port.
- `migrate`: one-shot schema step; the only service with the administrative credential.
- `api`: published on `127.0.0.1:${F402_HOST_PORT}` (3402 by default), runtime credential only.
- `worker`: supervisor plus the fixed child, runtime credential only.
- `buyer` (profile `buyer-daemon`) and `buyer-cli` (profile `buyer-cli`): no database credential; state on the `buyer-state` named volume.

Application containers run as `node` with a read-only root filesystem, `/tmp` as tmpfs, all capabilities dropped and `no-new-privileges`. No service mounts the Docker socket or runs privileged.

Exit codes of the buyer client: 0 success, 1 error, 2 usage, 3 not implemented in the M1 milestone (v0.1.0 no longer returns it), 4 another buyer holds the buyer lock or the lock is settling (retry after about 15 s; `status` shows the lock state, and a lock with unexpected contents needs an operator, see ADR-029). A buyer stopped gracefully releases the lock at once; after a crash or `docker kill` its lock becomes reclaimable only after 15 s, so a daemon started sooner exits 4 and `pnpm lab:up` fails until it is retried.

## Still planned at M1

`lab:reset`, `lab:scenario`, `buyer:run`, `trace:export`, `trace:validate`, `replay:build`, `replay:preview`, `lint`, `format:check`, `test:e2e`, `test:testnet` and `check` were requirements for later milestones (see the [M0 toolkit](M0_TOOLKIT.md)). They did not exist at M1. The v0.1.0 tree ships most of them under these names or close ones (`lab:scenarios`, `lab:buyer`); `check`, `lab:reset` and `test:testnet` exist in no milestone.
