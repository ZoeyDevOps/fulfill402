# Target quickstart — to be verified at M7

**These steps describe the completed application's intended experience. They are not runnable in this planning-only package.** Replace the planning README only after a clean-machine reproduction passes.

## Prerequisites
Git, Node.js 24 LTS, the exact pinned pnpm version, Docker Desktop with Compose and a Linux-container backend, and the ports documented by lab:doctor.

On Windows, open PowerShell in the project directory. Use Docker Desktop's supported backend and verify it is running. No global cloud account or paid LLM key is required for the simulated mode.

## Default local experience
1. Clone the published zoeydevops/fulfill402 repository after it exists.
2. Install the lockfile dependency set: pnpm install --frozen-lockfile.
3. Run pnpm lab:init. It creates ignored local credentials and simulated configuration only if missing.
4. Run pnpm lab:doctor. Fix the specific missing prerequisite or port conflict it reports.
5. Run pnpm lab:up. Wait for ready/healthy status, not merely container creation.
6. Open the printed loopback URL. Enter the generated local bootstrap code as directed by init. It must not be embedded in a public URL or committed file.
7. Confirm the prominent SIMULATED PAYMENTS label.
8. Start the fixed report purchase.
9. Follow the four scenario controls and inspect the timeline.
10. Download report and sanitized trace.
11. Run pnpm lab:down, then pnpm lab:up to preserve and recover the same local state.
12. Use the explicit reset command only when you intend to destroy local demo data.

Init must never overwrite an existing buyer journal. Down/up must not remove volumes.

## Optional real testnet experience
1. Read the real payment limitations.
2. Use a separate low-value Base Sepolia test wallet.
3. Fund with the verified test token through an officially documented faucet.
4. Add private signer/RPC configuration to ignored local state, never frontend variables.
5. Select the explicit Base Sepolia mode.
6. Verify chain, asset, payTo, exact amount, and facilitator support before signing.
7. Run one fixed-price purchase and inspect its real transaction/receipt.
8. Reproduce the documented recovery case.
9. Export only safe evidence. Preserve the original journal until outcome is known.

The application must reject mainnet configuration. A blockchain explorer link is meaningful only for a real testnet transaction, never a simulated receipt.

## Common problems
- Docker not running: start Docker Desktop and rerun doctor.
- Port in use: choose a validated local port consistently; do not relax Host/Origin protections.
- Worker exited intentionally: use F4 restart/recover.
- Paid request timed out: inspect the existing order; do not start another payment.
- RPC unavailable: real payment can remain unresolved; restore access and reconcile.
- State disappeared: check whether volumes or private buyer state were deleted. Data loss is outside the recovery guarantee.
- Package install differs: use the pinned package manager and frozen lockfile; do not silently upgrade SDKs.

Capture the actual tested OS/architecture, versions, commands, and results in docs/evidence/fresh-clone.md.

