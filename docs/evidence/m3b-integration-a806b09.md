# M3b integration evidence — revision a806b09

Independent execution by the conductor (Hermes), after closing both review round 2 findings. Written
2026-11-05 18:50 CET.

- Revision: `a806b097dbd32ca9033337fedcb56a24cd064b4a` on `agent/fulfill402-m3b-1734`, on top of `22407de` (round 1 fixes) and the M3a merge `da10d7f`
- Host: Windows 11, Node **24.19.0** (the repository asks for 24.22.0), pnpm 12.14.0
- Database: disposable PostgreSQL 17 container on 127.0.0.1:55433, fresh volume, no retained data

## The two round-2 findings, and what closed them

**1. A receipt could confirm a payment whose quoted transfer belonged to another authorization (P1).**
`verifyReceipt` counted matching `AuthorizationUsed` and `Transfer` logs independently, so a receipt that
consumed nonce A with a transfer to the wrong recipient and then nonce B with the quoted transfer was
reported `confirmed`. Evidence is now an association, not two coincidences: exactly one `AuthorizationUsed`
for this payer and nonce, exactly one quoted transfer, and that transfer must be the log immediately after
the authorization (EIP-3009 emits them in that order). Zero quoted transfers is `evidence_mismatch`; more
than one is `ambiguous_authorization_use`; a transfer that does not follow its authorization is
`evidence_mismatch`.

Red-green proof: with the source fix reverted, both new unit tests fail —
`× does not confirm a receipt whose quoted transfer belongs to another authorization` and
`× does not confirm when the quoted transfer is not the one this authorization used` — and with it restored,
`chain-evidence.test.ts` is 7 passed.

**2. The read-only reconciliation endpoint contract (conductor decision, ADR-050).**
Authorized option A: `RECONCILER_RPC_URL_FILE` is an opt-in, read-only setting; the four settling endpoints
stay refused in simulated mode; the refusal message names the exception; `packages/contracts/test/unit/config.test.ts`
asserts the exemption and each refusal. `BLOCKED.md` recorded the decision at that revision (the file was removed on 1 December 2026; see [docs/13](../13_DECISIONS_AND_SOURCES.md)).

## Commands and results

```
pnpm typecheck          exit 0
pnpm build              exit 0
pnpm test               exit 1  (scripts/lab doctor.test.ts only: Node >=24.22.0 <25 required, host has
                                 24.19.0; 232 passed, this one failed, 7 skipped)
pnpm test:integration   exit 0
```

`pnpm test:integration` at this revision: **90 passed, 0 failed** — db 39, worker 3, payments 2, api 46
(including the T18 reconciliation suite and the D1 periodic-pass tests).

## What this does not establish

No funded Base Sepolia settlement: the chain path is proven with a deterministic local reader, not on-chain.
Docker Compose, Playwright and a Node 24.22 run remain unverified. The upgrade of retained M2 data through
migrations 0002/0003 is proven in the migration suites, not against a production-shaped dataset.
