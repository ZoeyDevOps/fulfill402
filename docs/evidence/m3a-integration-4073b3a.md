# M3a integration evidence — revision 4073b3a

Independent execution by the conductor (the conductor), not by the implementer. Written 2026-11-05 01:55 CET to
close review round 2 finding 2: the status file claimed 81 integration tests, but the captured output in
the run log belonged to an earlier candidate, and the adversary's sandbox had no database to check with.

- Revision: `4073b3ac4820d0375771d4fe002acc7fecff1da5` on `agent/fulfill402-m3a-0057`
- Host: Windows 11, Node **24.19.0** (the repository asks for 24.22.0), pnpm 12.14.0
- Database: disposable `postgres@sha256:3b0cda93be7c8dba2ed484d19393d93845dc3dafb88973e248ba8e6d99d784e1`
  (PostgreSQL 17.11) in a container on 127.0.0.1:55433; fresh container, no retained data
- `pnpm lab:up` was not used

## Commands and results

```
pnpm install --frozen-lockfile   exit 0 (node_modules already present)
pnpm build                       exit 0
pnpm test:integration            exit 0
```

`pnpm test:integration` totals, per workspace package, from the captured run:

| package   | files         | tests                   |
| --------- | ------------- | ----------------------- |
| db        | 5 passed      | 39 passed               |
| worker    | 1 passed      | 3 passed                |
| payments  | 1 passed      | 2 passed                |
| api       | 3 passed      | 37 passed               |
| **total** | **10 passed** | **81 passed, 0 failed** |

The claim in `M3_STATUS.md` is therefore true at this revision. The earlier discrepancy was provenance: the
captured log covered 79 tests from the previous candidate.

## The T07 / D6 hang

Run alone against the same database, the process-death test completes deterministically:

```
pnpm --filter @fulfill402/api exec vitest run test/integration/execution.test.ts -t "T07"
Tests  1 passed | 11 skipped (12)     Duration 17.05s
```

The implementer's report explains the earlier three-run timeout: the test child passed no observer, so
nothing executed while the test waited. The production child always passed one. That defect is fixed and has
a regression test; the hang does not reproduce at this revision.

## What this does not establish

`pnpm test` is still exit 1 on this host for one unrelated reason: `scripts/lab` `doctor.test.ts` requires
Node >=24.22.0 <25 and this machine has 24.19.0. That failure is environmental and predates M3a. Nothing
here covers Docker Compose, Playwright, a funded Base Sepolia settlement, or the upgrade of retained M2 data
through migration 0002 — the last is M3b's (D8/T20).
