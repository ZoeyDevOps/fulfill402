# Contributing

Fulfill402 is maintained by [zoeydevops](https://github.com/zoeydevops).

The repository is implemented through milestone M7, merged into `main` (PR #13); v0.1.0 is the planned first release. Read `START_HERE.md`, `HANDOFF.md` and the milestone status files (`M0_STATUS.md` … `M7_STATUS.md`) before proposing changes; `docs/01_PRODUCT.md` fixes the scope.

Bug reports should include the payment mode, version/commit, scenario, safe reproduction steps, expected behavior, and a redacted trace if available. Never attach private keys, raw reusable payment authorizations, session tokens, or private RPC URLs.

Use GitHub private vulnerability reporting for security findings after it is enabled. Do not post a working exploit or credential publicly.

The initial v0.1.0 implementation is maintainer-curated. The owner reviews and performs merges. Assigned task branches may be committed and pushed by their assignee; integration follows `docs/12_AUTHORSHIP_AND_GIT.md`. Zoey reviews and creates owner-authored integration commits before changes enter main; only the bootstrap initial commit/push are reserved for Zoey. Accepted external human contributions must retain accurate attribution and required license notices.

Before proposing new features, check v1 exclusions. Extra chains, marketplaces, runtime LLMs, automatic refunds, and arbitrary code execution are out of scope.

The commands run today, from the repository root with Node 24.22.0 and pnpm 12.14.0: `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm test:integration` (needs `F402_TEST_ADMIN_URL` pointing at a PostgreSQL 17 database it creates and drops), `pnpm test:e2e` and `pnpm test:replay` (Chromium through Playwright), `pnpm trace:validate -- <file>`, and the lab scripts `pnpm lab:init|doctor|up|down|buyer|run|scenarios`. `docs/TOOLKIT.md` is the reference for the lab interface. Payments are simulated unless a testnet slice is explicitly authorized.
