# M7 decisions

Wave 1 of M7 (GitHub launch). Numbering continues from the M6 records (ADR-069).

## ADR-070 — v0.1.0 ships with simulated payments only

**Context.** Playbook M6 item 2 (funded Base Sepolia verification and settlement-to-DB recovery) and launch-checklist section C need a funded testnet buyer wallet, a facilitator and an RPC endpoint. The owner has not authorized funding a wallet. docs/08 line 21 says M7 cannot pass without funded proof. Its fallback (line 112) says to label the release simulation-only, remove verified-testnet claims and record the scope change explicitly. `AVAILABLE_PAYMENT_MODES` is `["simulated"]` (packages/contracts/src/constants.ts). The conductor recorded this decision on 10 November 2026; the owner left the choice to the conductor.

**Decision.**

- v0.1.0 is simulation-only: every payment in this repository comes from the simulated adapter, no funded Base Sepolia purchase has been made, and no verified-testnet, mainnet, audited or broad-compatibility claim is made (ADR-070).
- M6 item 2 is deferred, not closed. Launch-checklist section C stays unchecked and blocked. Both are owned by Zoey.
- No README, document, release note or replay label may claim on-chain settlement, verified testnet use, mainnet support, an audit or broad x402 compatibility. The F1–F4 evidence, the traces, the replay and the walkthrough stay labelled simulated.
- The optional read-only `RECONCILER_RPC_URL_FILE` (ADR-050) stays as built and is not evidence of chain use, because this build cannot create a real-mode payment.
- Section C does not block v0.1.0: under the docs/08 fallback it stays named as open. The other M7 items are judged on their own evidence ([M7_STATUS.md](../M7_STATUS.md)). If the owner publishes a release, it is labelled simulation-only.

**What would change it.** An owner-authorized funded Base Sepolia slice, in this order: the owner authorizes funding a buyer wallet (testnet ETH and test USDC, a spending limit), chooses the facilitator and RPC endpoint, and decides where the credentials live; then an assignment enables the funded mode; then that slice records its own evidence (transaction and receipt, the expected transfer, confirmation depth, package versions, result hash) and a new scope record that supersedes ADR-070.

**Consequences.** README.md, SECURITY.md, M6_STATUS.md and docs/11_GITHUB_LAUNCH_CHECKLIST.md carry the same sentence. The CI workflow at `.github/workflows/ci.yml` runs simulated payments only and needs no wallet, faucet or secret. It is committed on the M7 task branch and, since 13 November 2026, has run green twice on GitHub-hosted runners (runs `43497379955` and `43498379718` on draft pull request #13); this ADR is dated 11 November 2026 and that run does not change its scope statement. A testnet release would be a new version with its own record.
