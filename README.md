# Fulfill402

**Take the payment, do the work, and still have a record when something crashes.**

fulfill402 is a small, runnable implementation of the awkward part of paid APIs: HTTP 402 is how a client pays
for a call, but the hard questions come after the payment settles and before the result exists. What if the
buyer never sees the response? What if the worker dies mid-job? What if the buyer retries? This repository
answers those with an admission outbox, a generation-fenced worker, one canonical result row, and a trace you
can replay offline.

**Live walkthrough (read-only, no API):** <https://zoeydevops.github.io/fulfill402/>

### What you will see

- A recorded `challenge.issued` event for one fixed product: the 402 challenge as the lab logs it.
- A simulated settlement: the same simulated adapter the lab runs, so no wallet, chain or RPC is involved.
- A `result.published` event with its generation and byte length. F1 is the default example; F1, F2 and both
  F4 recordings publish a result, while F3 deliberately ends before publication. The canonical report and its
  SHA-256 checksum, `345bffa8…316f`, are repository fixtures ([`fixtures/expected-report.json`](fixtures/expected-report.json),
  [`fixtures/expected-report.sha256`](fixtures/expected-report.sha256)), and that digest is the hash-verification
  path for the exact report bytes: hashing the fixture, or any byte-identical copy of the report, must print it
  (the recorded F1 run is the matching trace, `docs/evidence/m6/8e2c65f/scenario-F1.json`). Once the owner's first
  deployment completes, the page will fetch only its own static assets and traces from Pages and will make zero
  requests to the live lab backend.

## Why this exists

A paid call has three failure points that most demos skip: a dropped response after the payment committed, a
worker that dies while the report is being produced, and a retry that must not charge twice. Here each one is a
named, reproducible scenario (F1–F4), the database's own state is the record, and the recovery is a path you
can walk — not a diagram in a slide.

## Five minutes

```bash
pnpm install --frozen-lockfile
pnpm lab:init && pnpm lab:doctor && pnpm lab:up --headless   # dashboard on http://127.0.0.1:3402
pnpm lab:run && pnpm lab:buyer purchase --run <id>           # a simulated purchase, admitted to SETTLED
```

The full sequence, the checks that need no Docker, and the scenario runs are under [Running it](#running-it).

**Status:** v0.1.1, simulation-only ([ADR-070](docs/M7_DECISIONS.md)). Every payment comes from the simulated
adapter; no funded testnet purchase has been made, and there is no testnet mode to switch on. The recorded
evidence comes from one Windows host (Node 24.22.0, pnpm 12.14.0, a disposable PostgreSQL 17 container,
Chromium). Merged milestones and their revisions are in [HANDOFF.md](HANDOFF.md).

Maintained by [zoeydevops](https://github.com/zoeydevops). Licensed under MIT.

## What the repository does

- **The strict-TypeScript workspace.** `apps/api`, `apps/worker`, `apps/buyer`, `apps/web`, `packages/contracts`, `packages/db`, `packages/payments`, `packages/report`, `packages/runtime` and `scripts/lab` — [M0](M0_STATUS.md), [M1](M1_STATUS.md).
- **The PostgreSQL 17 schema and roles.** `packages/db/migrations/0001` to `0003`, with separate migrator and runtime roles and invariants enforced in SQL — [M1](M1_STATUS.md).
- **The deterministic CSV report.** `packages/report` reproduces the golden `fixtures/expected-report.json` and its `fixtures/expected-report.sha256` by computing them — [M1](M1_STATUS.md).
- **The idempotent simulated purchase.** One order per idempotency key, one authorization bound to one order, and the buyer's journal, which is what lets a second attempt find the first order — [M2](M2_STATUS.md).
- **Durable execution and recovery.** Admission outbox to pg-boss, worker generation fencing, one canonical result row, a paid failed job left without a fake refund, and the settlement reconciler — [M3](M3_STATUS.md).
- **The four scenario controls.** F1 drop response, F2 duplicate purchase, F3 crash worker, F4 restart and recover — [M4](M4_STATUS.md), [docs/M4_DECISIONS.md](docs/M4_DECISIONS.md).
- **The operator dashboard and the event timeline.** Committed state, the authenticated event stream with cursor-resumed replay, and the inspector — [M5](M5_STATUS.md). The code is `apps/web` and the API's event routes.
- **The sanitized trace export.** `fulfill402.trace.v1` under an allowlist, with `pnpm trace:validate` — [M6](M6_STATUS.md), [docs/M6_DECISIONS.md](docs/M6_DECISIONS.md).
- **The static replay.** A read-only recording of the five M6a traces with its static-only proof and the walkthrough video — [evidence index](docs/evidence/m6/README.md), [walkthrough recording](docs/evidence/m6/a1415a2/walkthrough/walkthrough.webm). The replay is read-only, works offline and makes no API, payment or RPC request.

## What it does not claim

Production readiness, audited wallet security, universal exactly-once execution, automatic refunds, chain finality, verified testnet settlement or any on-chain transfer, broad x402 compatibility, or protection against database loss.

There is no testnet mode to switch on. The only payment mode this build accepts is `simulated` (`AVAILABLE_PAYMENT_MODES` in `packages/contracts/src/constants.ts`). The optional read-only `RECONCILER_RPC_URL_FILE` reader ([ADR-050](docs/M3_DECISIONS.md)) is not evidence of any chain use, because no real-mode payment can be created.

The scope is fixed in [docs/01_PRODUCT.md](docs/01_PRODUCT.md), the guarantees in [docs/04_PAYMENTS_AND_RECOVERY.md](docs/04_PAYMENTS_AND_RECOVERY.md), the scope decision in [docs/M7_DECISIONS.md](docs/M7_DECISIONS.md) (ADR-070), and the release gates in [docs/11_GITHUB_LAUNCH_CHECKLIST.md](docs/11_GITHUB_LAUNCH_CHECKLIST.md).

## Running it

### Checks and the recorded replay (no services)

Last verified: every command in this section exited 0 in the ordered run recorded in [readme-sequence-9620c63.md](docs/evidence/m7/readme-sequence-9620c63.md), including `pnpm replay:preview`, which served `http://127.0.0.1:4402/fulfill402/` and returned 200 for both the page and the trace index. At `1983814`, the last commit before the `v0.1.0` merge train, the same set was re-run on one Windows host with typecheck, format:check, lint, test (295 passed and 7 platform-skipped), build, trace:validate and replay:build all at exit 0, plus the accessibility project. CI runs the same gate on every pull request and every push to `main`; the `v0.1.0` commit `86a8251` passed it as run `46949718035`, 23 of 23 steps. Install ran as `pnpm install --offline --frozen-lockfile --ignore-scripts` against a warm package store.

Prerequisites: Node 24.22.0 and pnpm@12.14.0, the versions in `package.json` (`engines` and `packageManager`). Only `pnpm install` needs the network, to fill the package store. Nothing below needs Docker or PostgreSQL.

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm build
pnpm trace:validate -- docs/evidence/m6/8e2c65f/trace-F1.json
pnpm replay:build
pnpm replay:preview
```

`pnpm trace:validate` should print `valid fulfill402.trace.v1 … 16 events, seq 1..16` for that file. `pnpm replay:build` writes the static replay to `apps/web/build/replay/`, and `pnpm replay:preview` serves it on loopback only.

### Recovery scenarios F1–F4 (host processes, needs PostgreSQL 17)

Last verified: `pnpm lab:scenarios` exited 0 in the ordered run at `9620c63` — four scenarios in 37.7 s, evidence under the gitignored `.local/` ([readme-sequence-9620c63.md](docs/evidence/m7/readme-sequence-9620c63.md)) — which supersedes the M6a figures at `8e2c65f`. `pnpm test:integration` exited 0 from a fresh clone at `cef5b5e` after `pnpm build` (root run: 121 passed in 20 files) ([docs/evidence/m7/fresh-clone-cef5b5e.md](docs/evidence/m7/fresh-clone-cef5b5e.md)). The scenario run has not been repeated since `9620c63`, and later commits changed code in this area (the buyer client, `MILESTONE` and the health probe), so the claim rests on `9620c63`, not on the current tree.

Every lab control is loopback-only by TCP peer address and reads no forwarded header (ADR-052), so the scenarios run as host processes rather than through a port mapping.

Start a disposable `postgres:17` container published on `127.0.0.1` only. Its admin password is generated into ignored files under `.local/` and is never echoed:

```bash
mkdir -p .local
node -e 'const fs = require("node:fs"); const p = require("node:crypto").randomBytes(24).toString("hex"); fs.writeFileSync(".local/pg-admin-password", p); fs.writeFileSync(".local/pg-admin.env", "POSTGRES_PASSWORD=" + p + "\n")'
docker run -d --name fulfill402-test-pg --env-file .local/pg-admin.env \
  -e POSTGRES_USER=f402_admin -p 127.0.0.1:55432:5432 postgres:17
```

On Windows, run this block from Git Bash. It passes no absolute container path, so Git Bash's path conversion does not change it. The password stays in the container's environment, which is acceptable only because the container is disposable and loopback-bound.

Point the suites at it, in PowerShell:

```powershell
$env:F402_TEST_ADMIN_URL = "postgres://f402_admin:$(Get-Content .local/pg-admin-password)@127.0.0.1:55432/postgres"
```

or in a POSIX shell:

```bash
export F402_TEST_ADMIN_URL="postgres://f402_admin:$(cat .local/pg-admin-password)@127.0.0.1:55432/postgres"
```

Then:

```bash
pnpm build
pnpm test:integration
F402_SCENARIO_EVIDENCE_DIR=.local/scenarios pnpm lab:scenarios
```

`pnpm build` is not optional here: the integration suite starts the API, which serves the built dashboard,
and on a clone that has never been built it fails with `Error: build the dashboard first: pnpm build` (6
process cases fail, 5 are skipped). The `pnpm build` line in the no-services block above satisfies it, and
`pnpm test:e2e` produces the same build as a side effect. A fresh-clone run on 11 November 2026 recorded both
the failure and the passing retry: [docs/evidence/m7/fresh-clone-cef5b5e.md](docs/evidence/m7/fresh-clone-cef5b5e.md).

`F402_SCENARIO_EVIDENCE_DIR` matters: `pnpm lab:scenarios` otherwise writes into the tracked `docs/evidence/`. Each suite creates and drops its own databases. Remove the container with `docker rm -f fulfill402-test-pg`.

Caution: `pnpm test:e2e` rewrites the tracked M5 screenshots and `docs/evidence/m5/playwright-summary.json`. Run it before the scenarios, or restore `docs/evidence/m5` from git afterwards, or the scenario summary will record a dirty tree.

### Compose lab (dashboard and one simulated purchase)

Last verified: executed from a fresh clone at `cef5b5e` — `lab:init`, `lab:doctor` (9/9), `lab:up --headless` healthy in 28.1 s, `lab:run`, a simulated purchase admitted with payment SETTLED, and `lab:down` clean ([docs/evidence/m7/fresh-clone-cef5b5e.md](docs/evidence/m7/fresh-clone-cef5b5e.md)). Earlier: delivered in M1 ([M1_STATUS.md](M1_STATUS.md)).

Under Compose the lab controls are not enabled: `LAB_CONTROLS_ENABLED` is unset, so the API does not mount `/api/lab` and a request to it answers 404. If you enable the controls, ADR-052 still refuses any non-loopback peer with 403, so run the scenarios as host processes, as in the previous section.

```bash
pnpm lab:init
pnpm lab:doctor
pnpm lab:up --headless
pnpm lab:run
pnpm lab:buyer purchase --run <id>
pnpm lab:down
```

`--headless` matters. A plain `pnpm lab:up` also starts the buyer daemon, which holds the buyer lock, and the buyer CLI refuses to purchase while the daemon holds it. Open `http://127.0.0.1:3402` for the dashboard. `pnpm lab:init` writes the ignored local settings and the operator bootstrap code under `.local/`; neither is printed as a credential.

Two cases need care. `lab:init` generates a database secret under `.local/lab/secrets` when none exists and
keeps one that is already valid; `migrate` fails with `database_login_failed` (`SQLSTATE 28P01`) when the
`fulfill402_pgdata` volume and that secret disagree — typically a volume left by an earlier checkout while this
clone's `.local/` holds a different secret. `pnpm lab:doctor` still passes in that state: it checks the Docker
daemon, the port, the local files and the Compose model, and the mismatch only surfaces when the containers
start. A machine that never ran the lab has no such volume.

Confirm the cause before deleting anything: the migration service is the one that saw it, so read its log.

```bash
COMPOSE_PROJECT_NAME=fulfill402 docker compose --project-name fulfill402 \
  --file compose.yaml --env-file "${F402_LOCAL_DIR:-.local}/lab/compose.env" logs migrate | tail -1
```

Clearing the volume fixes it, and it is destructive. **It removes the project's named volumes: every order,
payment, attempt, result and event in the lab database, and the `fulfill402_buyer-state` volume — the buyer's
journal — whenever that volume exists.** `pnpm lab:down` deliberately never removes volumes, so this is a
separate command. It names the project twice on purpose — the flag and the environment variable — because
those volumes are shared across checkouts and Compose can fall back to `COMPOSE_PROJECT_NAME` when its model
fails to load:

```bash
COMPOSE_PROJECT_NAME=fulfill402 docker compose --project-name fulfill402 \
  --file compose.yaml --env-file "${F402_LOCAL_DIR:-.local}/lab/compose.env" down --volumes
```

That env file is the one `pnpm lab:init` writes in the checkout you are in; it moves with `F402_LOCAL_DIR`.

## Evidence and status

- [M0 compatibility](M0_STATUS.md), [M1 foundation](M1_STATUS.md), [M2 purchase](M2_STATUS.md), [M3 durable execution](M3_STATUS.md), [M4 scenarios](M4_STATUS.md), [M5 dashboard and timeline](M5_STATUS.md), [M6 evidence and replay](M6_STATUS.md), [M7 launch](M7_STATUS.md).
- [M6 evidence index](docs/evidence/m6/README.md) and the [walkthrough recording](docs/evidence/m6/a1415a2/walkthrough/walkthrough.webm).
- [HANDOFF.md](HANDOFF.md) for the active milestone, and [docs/11_GITHUB_LAUNCH_CHECKLIST.md](docs/11_GITHUB_LAUNCH_CHECKLIST.md) for the release gates.

## Documentation

- [START_HERE.md](START_HERE.md) — orientation.
- [docs/01_PRODUCT.md](docs/01_PRODUCT.md) — product and scope.
- [docs/02_ARCHITECTURE.md](docs/02_ARCHITECTURE.md) — what talks to what.
- [docs/03_DATA_AND_STATES.md](docs/03_DATA_AND_STATES.md) — what must survive a crash.
- [docs/04_PAYMENTS_AND_RECOVERY.md](docs/04_PAYMENTS_AND_RECOVERY.md) — the payment and recovery contract.
- [docs/06_SECURITY.md](docs/06_SECURITY.md) and [SECURITY.md](SECURITY.md) — the security model.
- [CONTRIBUTING.md](CONTRIBUTING.md), [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and [LICENSE](LICENSE).
