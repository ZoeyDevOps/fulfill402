# M0 compatibility status

**Successor:** M1 is reported in [M1 status](M1_STATUS.md). This file remains the M0 record.

M0 implementation and independent technical review are complete. Owner acceptance and integration are pending. This branch contains compatibility spikes only; it does not contain the application, a Compose stack, CI or a deployment. No M1 work is assigned or started.

This is the current milestone handoff. The root quickstart, handoff, changelog and planning toolkit describe the earlier bootstrap. Use the documents linked here for the implemented commands, decisions, evidence and next steps.

## Delivered behavior
- Exact Node 24.22.0, pnpm 12.14.0 and dependency pins with a frozen lockfile.
- Official x402 SDK challenge, authorization, separate verification/settlement, receipt, retry and wrapper-ordering experiments.
- PostgreSQL-backed immutable authorization binding before settlement dispatch, admission outbox only after confirmed settlement, and unresolved state after ambiguous outcomes.
- Buyer credential checks before order lookup, buyer-scoped recovery and one original authorization after response loss.
- Real PostgreSQL 17 queue tests with child-process death, retries, stale-attempt fencing and measured recovery.
- Evidence-recorder regression tests for private-key, signature, encoded-header and nested-value shapes, with documented heuristic limits.
- A native Linux PostgreSQL 17 provisioning script and retained source-run evidence.

## Validation and limits
Independent review reproduced all 63 tests and the typecheck on Node 24.22.0, pnpm 12.14.0 and the exact PostgreSQL 17.11 image digest. The two review findings are resolved. The integration candidate's final checks are recorded in [integration validation](docs/evidence/m0-integration.md).

The payment tests use an explicit stubbed chain. Funded Base Sepolia settlement, the live facilitator supported-pair response, on-chain token metadata and confirmation-depth proof remain deferred. These cannot be marked passed from local tests and remain required before verified-testnet or release claims. Docker Compose and native Windows execution are unverified. `skipLibCheck` remains enabled because of five known upstream pg-boss declaration errors; application code is checked in strict mode.

## Review materials
- [M0 command contract and exact pins](docs/M0_TOOLKIT.md)
- [Environment setup](docs/ENVIRONMENT_SETUP.md)
- [M0 decisions and source revisions](docs/M0_DECISIONS.md)
- [Source-run compatibility evidence](docs/evidence/compatibility.md)
- [Integration validation](docs/evidence/m0-integration.md)
- [Payment recovery contract](docs/04_PAYMENTS_AND_RECOVERY.md)
- [Measured scenario requirements](docs/07_TESTING_AND_SCENARIOS.md)

## Next steps
1. Zoey reviews this candidate and explicitly accepts or declines the funded-proof deferral for M0.
2. Zoey reviews and merges the pull request herself. This status does not imply acceptance, merge or release.
3. After acceptance, a separate M1 assignment can implement the workspace, persistence and deterministic report while applying the M0 decisions. M2/M3 must preserve binding, unresolved recovery, generation fencing and the measured queue settings.
4. Before verified-testnet or release claims, run the opted-in funded Base Sepolia checks with a private owner-local signer and record sanitized real evidence.
