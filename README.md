# Fulfill402

**A crash-recovery playground for paid AI-agent jobs over x402.**

**Status:** M0–M6 slices are merged into `main` (the latest merge is `2297f21`, PR #11). M7 launch work is in progress on a task branch, and no tag or release exists. v0.1.0 is simulation-only: every payment in this repository comes from the simulated adapter, no funded Base Sepolia purchase has been made, and no verified-testnet, mainnet, audited or broad-compatibility claim is made (ADR-070).

The recorded evidence comes from one Windows host (Node 24.22.0, pnpm@12.14.0, a disposable PostgreSQL 17 container, Chromium).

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

The scope is fixed in [docs/01_PRODUCT.md](docs/01_PRODUCT.md), the guarantees in [docs/04_PAYMENTS_AND_RECOVERY.md](docs/04_PAYMENTS_AND_RECOVERY.md), the scope decision in [docs/M7_DECISIONS.md](docs/M7_DECISIONS.md) (ADR-070), and the release gates in [docs/11_GITHUB_LAUNCH_CHECKLIST.md](docs/11_GITHUB_LAUNCH_CHECKLIST.md).

## Running it

### Checks and the recorded replay (no services)

Last verified: this task's own run on 11 November 2026 at `2297f21`, on one Windows host — every command below except `pnpm replay:preview` exited 0 (install, typecheck, test with 290 passed and 7 platform-skipped, build, trace:validate, replay:build). `pnpm replay:preview` is cited instead of re-run: [M6_STATUS.md](M6_STATUS.md) records it run by hand at `9fe0e58`.

Prerequisites: Node 24.22.0 and pnpm@12.14.0, the versions in `package.json` (`engines` and `packageManager`). Nothing below needs Docker, PostgreSQL or a network connection beyond the local package store.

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

Last verified: M6a at `8e2c65f` ([M6_STATUS.md](M6_STATUS.md)) — `pnpm test:integration` 0 (116 passed) and `pnpm lab:scenarios` 0 (F1 11/11, F2 9/9, F3 8/8, F4 restart-worker 7/7, F4 full restart 8/8). Not re-run for this README.

Every lab control is loopback-only by TCP peer address and reads no forwarded header (ADR-052), so the scenarios run as host processes rather than through a port mapping.

Start a disposable `postgres:17` container published on `127.0.0.1` only. Its admin password is generated into an ignored file under `.local/` and is never echoed:

```bash
mkdir -p .local
node -e 'process.stdout.write(require("node:crypto").randomBytes(24).toString("base64url") + "\n")' > .local/pg-admin-password
docker run -d --name fulfill402-test-pg \
  -e POSTGRES_USER=f402_admin \
  -e POSTGRES_PASSWORD_FILE=/run/secrets/pg-admin-password \
  -v "$(pwd)/.local/pg-admin-password:/run/secrets/pg-admin-password:ro" \
  -p 127.0.0.1:55432:5432 \
  postgres:17
```

On Windows, run this from Git Bash; if Docker Desktop rejects the mounted path, use `$(pwd -W)`, which gives the native `C:/…` form of the same directory.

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
pnpm test:integration
F402_SCENARIO_EVIDENCE_DIR=.local/scenarios pnpm lab:scenarios
```

`F402_SCENARIO_EVIDENCE_DIR` matters: `pnpm lab:scenarios` otherwise writes into the tracked `docs/evidence/`. Each suite creates and drops its own databases. Remove the container with `docker rm -f fulfill402-test-pg`.

Caution: `pnpm test:e2e` rewrites the tracked M5 screenshots and `docs/evidence/m5/playwright-summary.json`. Run it before the scenarios, or restore `docs/evidence/m5` from git afterwards, or the scenario summary will record a dirty tree.

### Compose lab (dashboard and one simulated purchase)

Last verified: delivered in M1 ([M1_STATUS.md](M1_STATUS.md)). Not re-verified at this revision: M4, M5 and M6 all list Compose as not run.

Under Compose the browser reaches the API through a port mapping, so every F1-F4 control answers 403 by design (ADR-052); run the scenarios as in the previous section.

```bash
pnpm lab:init
pnpm lab:doctor
pnpm lab:up
pnpm lab:run
pnpm lab:buyer purchase --run <id>
pnpm lab:down
```

`pnpm lab:up --headless` starts the stack without the buyer daemon, which is what `pnpm lab:buyer purchase --run <id>` needs, because the CLI refuses to run beside the daemon. Open `http://127.0.0.1:3402` for the dashboard. `pnpm lab:init` writes the ignored local settings and the operator bootstrap code under `.local/`; neither is printed as a credential.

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
