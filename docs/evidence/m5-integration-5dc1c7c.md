# M5 integration evidence — revision 5dc1c7c

Run by the implementer (the implementation environment) on 2026-11-06, from the task branch's worktree.

- Revision: `5dc1c7c` on `agent/fulfill402-m5-1538` (`57b8927` dashboard, `f14cb17` capability notice, `5dc1c7c` the stream stops polling when its response closes), on top of the M4 merge `41dbc44`
- Host: Windows 11, Node **24.19.0** (repository declares 24.22.0), pnpm 12.14.0
- Database: disposable `postgres:17` container (PostgreSQL 17.11) on 127.0.0.1:55434, fresh volume, no retained data

## Commands and results

```
pnpm typecheck                                      exit 0
pnpm build                                          exit 0
pnpm test                                           exit 1  (stops at scripts/lab doctor.test.ts: "Node.js >=24.22.0 <25 is required")
pnpm -r --workspace-concurrency=1 --no-bail run test   exit 1  251 passed, 1 failed (the same doctor check), 7 skipped
pnpm test:integration                               exit 0  db 44, worker 8, payments 2, api 54 = 108 passed
pnpm test:e2e                                       exit 0  3 passed (Chromium), see m5-ui.md
```

`pnpm test` failing is an environment failure, not a pass. The one failing test asserts the Node version, and this host has 24.19.0.

The API's 54 integration tests include the four new tests in `test/integration/dashboard.test.ts`:

- the snapshot's cursor and its null _authorizations created_;
- the refusal matrix for the buyer, no session, a foreign Origin, a foreign Host, malformed cursors and an unknown run;
- SSE `id` = seq with `Last-Event-ID` resume (no replay, no skip, live tail, header over query);
- the display allowlist (an unlisted key is withheld and counted).

They also include the M4 scenarios, whose F1 bundle check is now `controls_only_in_live_lab_chunk` (ADR-059).

## A failure during the run, and its cause

The first `pnpm test:integration` attempt (on `57b8927`) failed in two places:

1. `packages/db` `cli.test.ts` failed because of the environment. The first container's admin password was 12 characters, and the secret-file rule needs 16–256 printable characters. Recreating the container with a compliant password fixed it; no code changed.
2. `apps/api` `startup.test.ts` failed because of a real regression: the new dashboard had dropped the capability notice that the test requires in the served bundle. `f14cb17` restores it. The same suite also ran green at `f14cb17`. Every number above comes from the final run at `5dc1c7c`.

Not run: Compose / `lab:up`, `lab:scenarios` as a separate command (its scenarios ran inside `test:integration`), Node 24.22, Linux, funded Base Sepolia.
