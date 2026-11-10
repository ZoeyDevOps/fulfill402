# Toolkit and runtime command contract

## Selected stack

| Layer | Selection | Reason |
| --- | --- | --- |
| Runtime | Node.js 24 LTS | Supported LTS; one runtime throughout |
| Package management | pnpm workspaces | Explicit small monorepo; no Nx/Turborepo needed |
| Language | TypeScript strict mode | Shared contracts and inspectable code |
| API | Express | Direct HTTP lifecycle control |
| Payments | @x402/core, @x402/evm, viem | Official mechanisms and EVM primitives |
| Optional transport helpers | @x402/fetch / @x402/express only if M0 proves their retry/lifecycle behavior fits | Convenience cannot override recovery semantics |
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

These select tools, not an unverified compatible version set. At M0 resolve exact versions from the registry/source, install, compile, run the spike, and include the lockfile in the assigned task branch for owner review/integration. Pin the pnpm packageManager field, Node patch used, compatible x402 package versions, pg-boss version, and Postgres image digest. If cloud tests use native Postgres 17, also record server/package provenance and identify any untested container path; native tests do not verify the Docker image. Pin action commit SHAs when actual workflows are added at M7, not during M0.

Do not use unbounded latest tags in a release. Do not assume all x402 packages publish identical version numbers. Use supported compatible published packages and record the set.

## Planned commands
These are implementation requirements; they do not run in the planning-only package.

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
| pnpm test:replay | Build the replay and prove in Chromium, with no API, database, worker or RPC, that it requests only static assets and trace files |
| pnpm replay:walkthrough | Build the replay and record the 90–120 s walkthrough (`walkthrough.webm` + `walkthrough.json`) from the recorded simulated runs |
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
- simulated: default. No faucet, wallet funds, or LLM API. Explicit synthetic settlement table and labels.
- base-sepolia: explicit opt-in. One supported test asset, official SDK/facilitator, private buyer signer, RPC, bounded test spending.
- replay: static build with no live controls or secret configuration.

No production payment profile exists. A configured mainnet network fails startup.

## Configuration schema
Define and validate NODE_ENV, PORT, DATABASE_URL, PAYMENTS_MODE, LAB_CONTROLS_ENABLED, LOCAL_UI_ORIGIN, buyer address and secret credential paths, private state path, fixed test price, BASE_SEPOLIA_RPC_URL, TESTNET_FACILITATOR_URL, test token address, confirmation depth, queue retry/expiry/monitor parameters, and trace/report size limits.

Real mode requires the explicit testnet settings. Simulated mode must not accept a real facilitator or accidentally dispatch to a chain. Public replay build must not import server-only modules or keys.

## Environment verification performed while planning
The authoring environment exposed Node 24.19.0, Python 3.13.14, and Git 2.51.2. Package registry DNS was unavailable from the shell. No dependency installation, SDK compilation, queue spike, Docker run, or funded transaction was performed.

This limitation is why exact dependency pins remain M0 evidence rather than fabricated versions. Current primary documentation was consulted; installed-package behavior still needs verification.

