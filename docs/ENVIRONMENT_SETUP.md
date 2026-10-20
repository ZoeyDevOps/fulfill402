# M0 environment setup

This is the Linux setup exercised on 19 October 2026 for the disposable M0 compatibility spikes. It requires Node 24.22.0, pnpm 12.14.0 and an actual PostgreSQL 17 server. It does not start an application, a Compose project, or a CI workflow.

## Proven native Linux path
The source-run machine was Ubuntu 24.04.5 with build tools, OpenSSL and readline development headers, an existing `postgres` operating-system user, and root access for installation. It supplied Node 22 and PostgreSQL 16 initially; neither was used as compatibility evidence. The commands below require those Linux prerequisites and installation permissions. Keep machine-specific credentials in ignored local files.

```bash
# Node 24.22.0 from nodejs.org, checked against SHASUMS256.txt and its signature (nodejs/release-keys)
curl -fsSLO https://nodejs.org/dist/v24.22.0/node-v24.22.0-linux-x64.tar.xz
curl -fsSLO https://nodejs.org/dist/v24.22.0/SHASUMS256.txt
curl -fsSLO https://nodejs.org/dist/v24.22.0/SHASUMS256.txt.sig
git clone --depth 1 https://github.com/nodejs/release-keys.git
gpgv --keyring release-keys/gpg-only-active-keys/pubring.kbx SHASUMS256.txt.sig SHASUMS256.txt
grep ' node-v24.22.0-linux-x64.tar.xz$' SHASUMS256.txt | sha256sum -c -
mkdir -p /opt/node24 && tar -xJf node-v24.22.0-linux-x64.tar.xz -C /opt/node24 --strip-components=1
export PATH=/opt/node24/bin:$PATH COREPACK_ENABLE_DOWNLOAD_PROMPT=0
corepack enable pnpm            # pnpm 12.14.0 from the packageManager field

# Postgres 17.11 (needs flex and libicu-dev in addition to the preinstalled build tools)
apt-get install -y flex libicu-dev
scripts/m0/postgres17-native.sh build     # REL_17_11, commit-checked, into /opt/pg17
scripts/m0/postgres17-native.sh init      # loopback cluster on 127.0.0.1:54317, writes .local/m0-postgres.env
set -a; . .local/m0-postgres.env; set +a
pnpm install --frozen-lockfile && pnpm m0:check
```

The script verifies the official PostgreSQL source tag and commit, builds into `/opt/pg17`, and creates an isolated cluster on `127.0.0.1:54317` with a dedicated database and role. Confirm the server with `SHOW server_version;`, not the client version. The `status` command checks readiness; `stop` and `start` retain the cluster data. A replacement cloud machine may lose both `/opt` installs and `/var/lib/fulfill402/pg17`. The script is Linux-specific; native Windows and Docker Compose have not been verified.

The session could reach the npm registry, nodejs.org, Docker Hub, Ubuntu archives and GitHub, but facilitator, Base Sepolia RPC/explorer and several primary documentation hosts were blocked. Funded settlement, live facilitator support, on-chain metadata and confirmation proof remain deferred. Prefer an owner-local signer for a later explicitly opted-in funded test; never print or commit keys, full payment headers, tokens, private endpoints or local credentials.

## Independent container verification
Independent review also ran frozen installation and the canonical suite with Node `24.22.0-bookworm-slim` and `postgres:17.11@sha256:2d2b8998d31037bf721cfdf764d76ba74171b4fab3431b7f72c27c56ddbdf9e3`. PostgreSQL reported 17.11. The database used an isolated temporary container network, no published database port and disposable storage. This verifies the image path used by the test suite; it does not verify an application Compose stack. See [integration validation](evidence/m0-integration.md).

## Commands and safety
Read the [M0 command contract](M0_TOOLKIT.md) and [compatibility evidence](evidence/compatibility.md). Use `DATABASE_URL` only for an isolated disposable test database: the suites create and drop `m0_boundary`, `m0_queue` and `m0_pgboss`. They refuse a server major version other than 17. The native script's ignored `.local/m0-postgres.env` contains the local connection information; do not copy it into evidence. Do not reset a database with ambiguous payments.

The default local tests use a stubbed chain. They demonstrate lifecycle and recovery behavior, not funded transfers or production readiness. Configuration for later application milestones remains a requirement rather than a working interface.
