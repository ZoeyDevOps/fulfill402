# M0 toolkit and runtime command contract

## Selected stack

| Layer | Selection | Reason |
| --- | --- | --- |
| Runtime | Node.js 24 LTS | Supported LTS; one runtime throughout |
| Package management | pnpm workspaces | Explicit small monorepo; no Nx/Turborepo needed |
| Language | TypeScript strict mode | Shared contracts and inspectable code |
| API | Express | Direct HTTP lifecycle control |
| Payments | @x402/core, @x402/evm, viem | Official mechanisms and EVM primitives |
| Optional transport helpers | Not used by the application (M0 result): @x402/express runs the handler before settlement and @x402/fetch signs a new authorization on every 402 | Convenience cannot override recovery semantics |
| Database driver | pg (node-postgres) | Short explicit transactions and visible SQL |
| Persistence | Postgres 17 | Domain, result, event, outbox, and queue durability |
| Queue | pg-boss | Avoid Redis and a custom durable queue |
| Validation | Zod | Validate HTTP/config/trace boundaries |
| Frontend | React 19, Vite, plain CSS | Focus on timeline; static replay build |
| Testing | Vitest, Playwright | Domain/integration and real UI evidence |
| Logging | Pino with field redaction | Structured events with safe errors |
| Local orchestration | Docker Compose | Reproducible Postgres/API/worker processes |
| CI | GitHub Actions | Deterministic checks with read-only PR permissions |
| Public replay | GitHub Pages static build | No publicly mutable backend |
| Licensing | MIT | Small permissive original project |

## Pinned versions (M0, 19 October 2026)
Resolved from the registry and installed for the M0 compatibility work; evidence and source revisions are in [compatibility evidence](evidence/compatibility.md). The lockfile is `pnpm-lock.yaml`.

| Component | Pin | Notes |
| --- | --- | --- |
| Node.js | 24.22.0 (LTS "Krypton") | `.node-version`; `engines.node` is `>=24.22.0 <25` |
| pnpm | 12.14.0 | `packageManager` field; activated through Corepack 0.36.0 bundled with Node 24 |
| @x402/core, @x402/evm | 2.28.0 | x402-foundation/x402 commit `6b6ee91f`; application dependencies |
| @x402/fetch, @x402/express | 2.28.0 | M0 spike only, to evidence their behavior; not application dependencies |
| viem | 2.57.7 | Satisfies @x402/evm `^2.48.11` |
| pg | 8.23.1 | node-postgres |
| pg-boss | 12.38.0 | Requires Node >= 22.12; see queue configuration below |
| express | 5.3.0 | Spike servers; API framework for M1 |
| TypeScript | 7.0.2 | `strict`, `skipLibCheck: true` (pg-boss declarations reference an unexported type) |
| Vitest / Vite | 5.0.5 / 8.3.4 | Vite is a required Vitest peer |
| @types/node, @types/pg, @types/express | 24.19.2, 8.23.1, 5.0.6 | |
| Postgres server | 17.11 | Cloud: built from `REL_17_11` (`083ac033`) by `scripts/m0/postgres17-native.sh` |
| Postgres image | `postgres:17.11@sha256:2d2b8998d31037bf721cfdf764d76ba74171b4fab3431b7f72c27c56ddbdf9e3` | Native cloud run could not use Docker; independent review ran the full suite against this digest |

Zod remains the validation choice; M0 did not pin it directly (x402 uses zod 3.25.76 transitively). Pin action commit SHAs when actual workflows are added at M7, not earlier.

Do not use unbounded latest tags in a release. Do not assume all x402 packages publish identical version numbers. Use supported compatible published packages and record the set.

### Queue configuration (measured at M0)
pg-boss expiry and heartbeat sweeps run in its supervisor's monitor pass, so recovery time depends on the supervisor intervals, not only on the queue options. With the defaults (60 s supervise and monitor intervals) a killed worker's job was redelivered after 60.6–60.8 s in every run, outside the 45 s target. The measured configuration that meets it:

| Setting | Value |
| --- | --- |
| Queue | `retryLimit: 2`, `retryDelay: 1`, `retryBackoff: false`, `expireInSeconds: 60`, `heartbeatSeconds: 10` |
| Supervising instance (API process) | `superviseIntervalSeconds: 5`, `monitorIntervalSeconds: 5` |
| Worker | `batchSize: 1`, `pollingIntervalSeconds: 0.5`, heartbeat refresh 5 s (default `heartbeatSeconds / 2`) |

## Commands implemented at M0
These exist and were run in the M0 session. They cover the disposable compatibility spikes only; they are not the application.

| Command | Behavior |
| --- | --- |
| pnpm install --frozen-lockfile | Reproduce the pinned dependency graph |
| pnpm typecheck | Strict type-check of every workspace package (currently only `spikes/m0`) |
| pnpm m0:guard | Evidence-recorder guard tests with fixed dummy values; also validates the committed `docs/evidence/m0` files |
| pnpm m0:sdk | Official x402 SDK lifecycle checks; no network or database |
| pnpm m0:boundary | Payment boundary against Postgres 17, including the spike-level buyer credential gate; needs `DATABASE_URL` |
| pnpm m0:queue | pg-boss crash/retry/fencing measurements with real child processes; needs `DATABASE_URL` (about 2.5 minutes) |
| pnpm m0:check | All of the above in order |
| scripts/m0/postgres17-native.sh build\|init\|start\|stop\|status | Linux cloud only: build Postgres 17.11 from the official tag and run an isolated loopback cluster; writes `DATABASE_URL` to ignored `.local/m0-postgres.env` |

Set `M0_EVIDENCE_DIR` to write JSON observations. The recorder enforces plain JSON with identifier field names and short strings and rejects the secret formats the spike handles; it does not check what values mean and is not general secret detection (see compatibility evidence §10.2).

## Planned commands
These are implementation requirements for later milestones. The install, typecheck, and `m0:*` commands above exist today. The application commands below remain planned; typecheck covers only the M0 spike until M1 adds packages.

| Command | Target behavior |
| --- | --- |
| pnpm install --frozen-lockfile | Reproduce pinned dependency graph |
| pnpm lab:init | Create missing ignored local config/credentials; never overwrite existing journal |
| pnpm lab:doctor | Check Node, package manager, Docker/Compose, ports, volume access, selected profile |
| pnpm lab:up | Build/start Postgres, API/UI, supervised worker, and deterministic buyer daemon; wait for health |
| pnpm lab:down | Stop services while retaining named volumes and buyer state |
| pnpm lab:reset -- --confirm-local-reset | Destructive local reset with explicit profile/unknown-payment guard |
| pnpm lab:scenario -- F1 | Run a named reproducible scenario; F1–F4 only |
| pnpm buyer:run | Signal the single buyer daemon to purchase/resume using its durable journal; headless test mode disables the daemon |
| pnpm trace:export -- RUN_ID | Export safe committed events |
| pnpm trace:validate -- PATH | Validate schema and redaction of an exported trace |
| pnpm replay:build | Build static replay with sanitized recorded runs |
| pnpm replay:preview | Serve read-only replay locally |
| pnpm lint | Lint source |
| pnpm format:check | Check formatting |
| pnpm typecheck | Compile/type-check workspace contracts |
| pnpm test | Unit tests |
| pnpm test:integration | Real Postgres integration and scenario assertions |
| pnpm test:e2e | Playwright live and replay tests |
| pnpm test:testnet | Explicit opt-in funded Base Sepolia suite |
| pnpm build | Build every application and package |
| pnpm check | Run deterministic release checks, excluding funded testnet |

Implement wrappers in Node with fixed argv and child_process.spawn without shell interpolation, so PowerShell/Bash quoting does not change behavior.

## Profiles
- simulated: default. No faucet, wallet funds, or external model API. Explicit synthetic settlement table and labels.
- base-sepolia: explicit opt-in. One supported test asset, official SDK/facilitator, private buyer signer, RPC, bounded test spending.
- replay: static build with no live controls or secret configuration.

No production payment profile exists. A configured mainnet network fails startup.

## Configuration schema
Define and validate NODE_ENV, PORT, DATABASE_URL, PAYMENTS_MODE, LAB_CONTROLS_ENABLED, LOCAL_UI_ORIGIN, buyer address and secret credential paths, private state path, fixed test price, BASE_SEPOLIA_RPC_URL, TESTNET_FACILITATOR_URL, test token address, confirmation depth, queue retry/expiry/heartbeat/supervise/monitor parameters (M0 measured values above), and trace/report size limits.

Real mode requires the explicit testnet settings. Simulated mode must not accept a real facilitator or accidentally dispatch to a chain. Public replay build must not import server-only modules or keys.

## Environment verification performed while planning
The authoring environment exposed Node 24.19.0, Python 3.13.14, and Git 2.51.2. Package registry DNS was unavailable from the shell. No dependency installation, SDK compilation, queue spike, Docker run, or funded transaction was performed.

## Environment verification at M0 (Linux cloud, 19 October 2026)
The session provided Node 22.22.0, Postgres 16.15, and a Docker CLI without a daemon. Node 24.22.0 was installed from nodejs.org after SHA-256 and release-signature verification, Postgres 17.11 was built from the official source tag, and starting a Docker daemon was refused by the session's permission policy. The npm registry, nodejs.org, Docker Hub, and GitHub git transport were reachable; Base Sepolia RPC endpoints, x402.org, docs.x402.org, Base and Circle documentation sites were blocked by the environment's network policy. Details: [compatibility evidence](evidence/compatibility.md).
