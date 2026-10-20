# M0 integration validation

The candidate is based on bootstrap revision `eca5c03` and reviewed implementation revision `f603eab`. Executable spikes, tests, provisioning script, lockfile and original observations are byte-identical to the reviewed implementation. The root package description and milestone documentation differ. The current handoff is [M0 status](../../M0_STATUS.md).

## Checks actually run
On 20 October 2026, frozen dependency installation and `pnpm m0:check` both exited 0 using Node 24.22.0, pnpm 12.14.0 and PostgreSQL 17.11 (Debian 17.11-1.pgdg13+2). Strict application typechecking passed; all 63 tests passed: guard 29, SDK 17, boundary 11, queue 6. `bash -n scripts/m0/postgres17-native.sh` also exited 0. The final queue evidence was recorded at `2026-10-20T09:34:42.471Z`.

The run exercised the exact Node and PostgreSQL image digests listed in [machine-readable validation](m0-integration.json). PostgreSQL used temporary storage on an isolated container network with no published database port. Both containers and their network were removed after evidence collection. This verifies the tested container image path; Docker Compose and native Windows execution remain unverified.

The tested tree is recorded in the validation JSON. Documentation and this evidence were finalized after that run; no executable code, test, lockfile or runtime configuration changed afterward. Original source-run JSON files retain their original timestamps and measurements; they were not overwritten by this run.

## Queue measurements
Each value is milliseconds from process death to reclaim. Tuned recovery met the 45,000 ms target in three trials; default supervision exceeded it. These are lab observations rather than performance guarantees.

| Profile | Trial | Kill to reclaim (ms) |
| --- | --- | --- |
| tuned-heartbeat | 1 | 15652 |
| tuned-heartbeat | 2 | 14145 |
| tuned-heartbeat | 3 | 15632 |
| tuned-expiry-without-heartbeat | 1 | 20632 |
| default-supervision-heartbeat | 1 | 60652 |

Real child-process tests also passed for stale generation publication, conditional queue completion and retry exhaustion. The canonical report hash matched the fixture.

## Deferred proof
The payment tests use an explicit stubbed chain. Funded Base Sepolia settlement, live facilitator support, on-chain metadata and confirmation-depth proof remain deferred. Local tests do not satisfy those checks. The known upstream pg-boss declaration issue still requires `skipLibCheck`; strict application typechecking is enabled.

## Integration status
Owner acceptance, publication and merge are pending. The tested code is ready for review with the above deferrals. This record does not authorize a release or subsequent milestone.
