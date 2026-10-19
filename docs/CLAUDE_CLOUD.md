# Claude Code cloud development

## Connect after the initial push
Zoey first follows [owner setup](OWNER_SETUP.md) to put the bootstrap on main. At [Claude Code](https://claude.ai/code), connect GitHub, authorize the Claude GitHub App for the private `ZoeyDevOps/fulfill402` repository, select it and main, and use an assigned task branch. Check the chosen repository/branch before work. Give Claude [M0 only](tasks/M0_CLAUDE_TASK.md). No Claude connection or cloud session was exercised during bootstrap.

The official [onboarding guide](https://code.claude.com/docs/en/web-quickstart) and [cloud authentication guide](https://code.claude.com/docs/en/claude-code-on-the-web#github-authentication-options) were checked on 19 October 2026. Terminal `/web-setup` is an alternative; it shares the local GitHub token with Claude and is an owner choice, not needed for browser onboarding.

## Establish the environment before compatibility claims
Project requirements are **Node 24 LTS**, **Postgres 17**, pnpm workspaces, node-postgres, and pg-boss; no Redis. M0 chooses and records exact compatible package versions, Node patch, pnpm version, and Postgres image digest. Do not silently downgrade the architecture to match the hosted machine.

Anthropic's [environment documentation](https://code.claude.com/docs/en/cloud-environments#installed-tools) currently lists Node 20/21/22 and Postgres 16, plus Docker/Compose. Treat that as documentation, not proof of the session's installed tools. Ask Claude to inspect:

```bash
node --version
pnpm --version
psql --version
docker version
docker compose version
```

These are discovery commands, not checks run in Claude during bootstrap. Record failures too. Install/select Node 24 and provision an isolated Postgres 17 instance for M0. Validate the actual server with `SHOW server_version;`, not just the client binary. Verify Docker daemon access, image pull access, and retained data before choosing containers; otherwise provision native Postgres 17 within the environment and document the tested startup method. Do not use the preinstalled Postgres 16 as substitute evidence. If neither route works, record that blocker and complete other M0 evidence.

Use the cloud environment selector to configure network access, variables, and a setup script when needed. Allow the package/image registries and precise official documentation/provider hosts needed for the task. Cached files do not imply running services; start the test database each session and check readiness. Source: [cloud environment setup](https://code.claude.com/docs/en/cloud-environments).

## Installation and startup as files become available
There is currently **no package.json, lockfile, Compose file, application, test runner configuration, or CI workflow**. Do not run invented `lab:*` or test scripts.

During M0, create only the manifests, pinned dependencies, lockfile, minimal spike code, and real checks needed for compatibility. Record the exact successful install/start/check commands in `docs/evidence/compatibility.md` and update [TOOLKIT.md](TOOLKIT.md). Once the pins and lockfile exist, later sessions install with the pinned pnpm version and `pnpm install --frozen-lockfile`. Inspect root `package.json` scripts before running checks. M0 is not authorization for the M1 application scaffold.

M0 must document its Postgres 17 startup, isolated database/role, `DATABASE_URL`, readiness probe, migration/queue setup, process cleanup, and restart procedure. Never reset a database containing ambiguous payments. Later M1 supplies `lab:init`, `lab:doctor`, `lab:up`, and `lab:down`; the [toolkit](TOOLKIT.md) and [target quickstart](QUICKSTART_TARGET.md) remain requirements until implemented and tested. Add a cloud setup script only after its commands are proven; bootstrap adds none.

## Configuration and secrets
Use the default simulated profile without funded credentials. The [configuration contract](TOOLKIT.md#configuration-schema) defines database, profile, local auth, and optional testnet inputs; [security](06_SECURITY.md) defines access boundaries. Put machine-local credentials/journals in ignored `.env` / `.local/` or the cloud environment configuration. Environment variables are readable by session processes; do not print them. Network secrets may suit supported API-header credentials, but are not a wallet-signing mechanism. Prefer owner-local funded testnet evidence until the signer boundary is reviewed. Never put keys in Git, prompts, logs, frontend `VITE_` variables, PRs, or replay assets. Keep any testnet private signer in the buyer process only.

## Evidence, review, and integration
Read [CLAUDE.md](../CLAUDE.md), its AGENTS import, and [HANDOFF.md](../HANDOFF.md). Confirm settings load and inspect actual commit/PR attribution before pushing. Run the active milestone's available checks, preserve redacted outputs and versions, and state blocked/skipped tests separately. Claude updates HANDOFF and relevant docs, then stops at the assigned gate with a reviewable task branch. Codex reviews and locally reproduces relevant checks; Zoey follows [controlled integration](12_AUTHORSHIP_AND_GIT.md) before assigning the next milestone.
