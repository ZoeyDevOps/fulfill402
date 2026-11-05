> Resolved: the conductor chose option A (ADR-050, M3b, merged in `bbf379d`). Kept as the historical record; M4 has no blocker.

# BLOCKED — conductor decision needed: an RPC endpoint in the simulated-only build (M3b review round 1, finding 1)

Task: FULFILL402-M3b, branch `agent/fulfill402-m3b-1734`.
- Review round 1 findings 2 (an examination that threw kept its place) and 3 (receipt logs not tied to their transaction) are fixed and tested. They need no decision.
- Finding 1 is implemented as option A below. Option A relaxes an M1 rule, so it needs the conductor's authorization.

## The conflict
- Finding 1 requires the running API to construct a configured chain reader, and a test of that entry point against deterministic JSON-RPC responses.
- This build has one available profile, simulated (`AVAILABLE_PAYMENT_MODES`).
- M1's rule is that simulated mode must not accept a real facilitator or RPC endpoint (`packages/contracts/src/config.ts`, docs/M1_TOOLKIT.md).
- The dashboard says "Nothing here contacts a facilitator, an RPC endpoint or a blockchain".
- Reproduced on this branch with `parsePaymentMode` (Node 24.19.0):

```
["PAYMENTS_MODE"] unsupported_profile: PAYMENTS_MODE=base-sepolia is not available in this build
["BASE_SEPOLIA_RPC_URL"] unsupported_profile: simulated mode does not accept a real facilitator or RPC endpoint; remove BASE_SEPOLIA_RPC_URL
["RECONCILER_RPC_URL_FILE"] accepted: simulated
```

No supported runtime path can carry a chain reader unless one of those rules changes.

## What the branch does (option A)
- `apps/api/src/main.ts` reads the optional `RECONCILER_RPC_URL_FILE`: a secret file holding an http(s) endpoint, checked by `parseRpcEndpoint` and never logged. An invalid value is refused by variable name only.
- It builds `createRpcChainReader` and passes it to the reconciler the process starts. `api_ready` reports `chainReconciliation: configured | not_configured`.
- Unset (the lab and Compose default), behavior and the dashboard statement are unchanged.
- Set, the API reads the chain only while an open real-mode payment exists. This build cannot create one, because purchases are simulated only. The four refused variables stay refused.
- Test: "D1: the API process reconciles through its configured chain reader…" starts `apps/api/src/main.ts` with the secret pointing at a deterministic local JSON-RPC server.
  - The process's startup pass admits a confirmed lost-hash payment.
  - A later periodic pass admits one mined afterwards.
  - The endpoint never appears in the process output.

## Conductor decision — 2026-11-05: option A (authorized)

**`RECONCILER_RPC_URL_FILE` is an authorized, opt-in, read-only setting of the simulated build.**

Reasoning: the M1 rule exists so a simulated lab cannot reach a settling endpoint. This variable names a
*reader*, never a payer, and the API contacts it only while an open real-mode payment exists — which this
build cannot create, because purchases are simulated only. Option B would make the wiring unreachable and
move D1 to the M7 funded gate; option C would leave the reconciler unproven. A is the only option that keeps
the rule's intent and makes the evidence path testable.

The contract is aligned rather than merely overwritten (`packages/contracts/src/config.ts`): the four
settling endpoints stay refused in simulated mode, the refusal message names the exception, and a test asserts
both halves. Recorded as ADR-050.

## Resolved earlier (kept for the record)

### M3a — migration 0002 for D4 (resolved)

Task: FULFILL402-M3a, branch `agent/fulfill402-m3a-0057`. Review round 1 findings 1 (consumer) and 2 (sweep cursor) are fixed and tested. Finding 3 cannot be resolved by the implementer, because it needs a scope decision.

#### The conflict
- D4 says: "Migration 0002 permits QUEUED→FAILED, but runtime code never applies it." The same assignment says: "Do not touch … the migration work — they are M3b."
- On the assigned base `d59d30a` there is no migration 0002. It exists only on the unmerged `agent/fulfill402-m3-v2-1510`, bundled with the reconciler's `payment_reconciliation` table. In `0001_foundation.sql`, `app.order_transition_allowed` has no `('QUEUED', 'FAILED')` pair.
- There was no separate conductor authorization for adding a migration in M3a.

#### What I tried
I implemented D4 as assigned and added the smallest migration it needs: `packages/db/migrations/0002_pre_claim_failure.sql`. It replaces `app.order_transition_allowed` with the same list plus `('QUEUED', 'FAILED')` and changes no row and no other rule (ADR-045).

Exact error without it. I moved `0002` aside, left everything else unchanged and ran `vitest run test/integration/execution.test.ts -t "D4"` (apps/api, real PostgreSQL 17 and pg-boss). It fails with:

```
error: orders state QUEUED -> FAILED is not allowed
 ❯ ../worker/src/executor.ts:309:9
 ❯ ExhaustionSweeper.pass ../worker/src/executor.ts:288:55
```

The error is SQLSTATE `F4003`, raised by `app.raise_transition` from `app.guard_orders`. The file was restored afterwards.

#### The decision needed (one of)
- **A. Authorize `0002_pre_claim_failure.sql` as M3a scope.** This is the current branch state, and every gate reported in M3_STATUS.md includes it.
  - M3b's reconciler schema becomes `0003`.
  - M3b's T20 retained-data upgrade proof then covers 0001 → 0002 → 0003.
- **B. Make D4 depend on M3b.** M3b ships a migration containing `QUEUED -> FAILED`. M3a then has to:
  - delete `0002_pre_claim_failure.sql`;
  - put the schema-version (2 → 1) and migration-count assertions back. They are in `packages/db/test/{unit/migrations,integration/migrate,integration/cli}.test.ts`, `apps/api/test/integration/startup.test.ts`, `apps/worker/test/integration/worker.test.ts` and the `version: 2` fixtures in `apps/{api,buyer,web}/test/unit`;
  - leave D4 (the sweep's QUEUED branch, its test and the pagination test, which recovers a QUEUED order) open until M3b lands. M3a's D4 gate would not be met.
- **C. Considered and not recommended:** failing the order inside 0001's rules through a synthetic claim (QUEUED → RUNNING → FAILED in one transaction). It records an attempt that no delivery made, and generation 1 is never a real claim.

**Recommendation: A.** The change is one transition and touches no data, and the D4 test proves it against a real pg-boss job. Until the decision is made, the branch keeps `0002` so that D4 and its tests stay green. Nothing else in M3a depends on it.

#### Conductor decision — 2026-11-05

**Authorized. Keep `packages/db/migrations/0002_pre_claim_failure.sql` in M3a.**

The conflict was in the assignment, not in the implementation: D4 cannot be closed without that transition,
and the same brief reserved "migration work" for M3b. Resolved as follows:

1. The one-line transition (`QUEUED -> FAILED`, no other rule or row changed) is M3a work and stays.
2. The retained-data upgrade proof (D8/T20) remains M3b's, as ADR-045 already says.
3. No further migration is added in M3a. The reconciler's `payment_reconciliation` table stays on the
   unmerged pass-2 branch until M3b assigns it.
4. Independent evidence for review round 2 finding 2 is in
   `docs/evidence/m3a-integration-4073b3a.md` (81 integration tests passing at revision `4073b3a`).

This file records a resolved decision; it is not an open blocker.
