#!/usr/bin/env bash
# M0 native Postgres 17 for Linux cloud sessions without a Docker daemon.
# Builds the official REL_17_11 source tag, runs an isolated loopback-only
# cluster as an unprivileged OS user, and writes DATABASE_URL to an ignored file.
# This verifies native Postgres 17 only; it does not verify the container path.
set -euo pipefail

PG_TAG="${PG_TAG:-REL_17_11}"
PG_COMMIT="${PG_COMMIT:-083ac033419f690758508e08c1736089384bbee8}"
PG_PREFIX="${PG_PREFIX:-/opt/pg17}"
PG_SRC="${PG_SRC:-/var/tmp/fulfill402-src/postgres-17}"
PG_DATA="${PG_DATA:-/var/lib/fulfill402/pg17}"
PG_PORT="${PG_PORT:-54317}"
PG_OS_USER="${PG_OS_USER:-postgres}"
DB_NAME="${DB_NAME:-fulfill402_m0}"
DB_ROLE="${DB_ROLE:-fulfill402_m0}"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ENV_FILE="${ENV_FILE:-$REPO_ROOT/.local/m0-postgres.env}"

as_pg() { runuser -u "$PG_OS_USER" -- "$@"; }

build() {
  missing=""
  for tool in git gcc make bison flex pkg-config perl; do
    command -v "$tool" >/dev/null 2>&1 || missing="$missing $tool"
  done
  if [ -n "$missing" ]; then
    echo "missing build tools:$missing (Ubuntu: apt-get install flex bison build-essential pkg-config" \
      "libreadline-dev zlib1g-dev libssl-dev libicu-dev)" >&2
    exit 1
  fi
  if [ -x "$PG_PREFIX/bin/postgres" ]; then
    echo "already installed: $("$PG_PREFIX/bin/postgres" --version)"; return
  fi
  mkdir -p "$(dirname "$PG_SRC")"
  [ -d "$PG_SRC/.git" ] || git -c advice.detachedHead=false clone -q --depth 1 --branch "$PG_TAG" https://github.com/postgres/postgres.git "$PG_SRC"
  actual="$(git -C "$PG_SRC" rev-parse HEAD)"
  if [ "$actual" != "$PG_COMMIT" ]; then
    echo "unexpected $PG_TAG commit: $actual (expected $PG_COMMIT)" >&2; exit 1
  fi
  (cd "$PG_SRC" && ./configure --prefix="$PG_PREFIX" --with-openssl --with-icu --with-readline >/dev/null \
    && make -j"$(nproc)" -s >/dev/null && make -s install >/dev/null)
  "$PG_PREFIX/bin/postgres" --version
}

init() {
  if [ -f "$PG_DATA/PG_VERSION" ]; then echo "cluster exists: $PG_DATA"; return; fi
  mkdir -p "$PG_DATA" && chown "$PG_OS_USER" "$PG_DATA" && chmod 700 "$PG_DATA"
  as_pg "$PG_PREFIX/bin/initdb" -D "$PG_DATA" -U postgres --auth-local=peer --auth-host=scram-sha-256 \
    --encoding=UTF8 --locale=C.UTF-8 >/dev/null
  cat >> "$PG_DATA/postgresql.conf" <<CONF
listen_addresses = '127.0.0.1'
port = $PG_PORT
unix_socket_directories = '$PG_DATA'
CONF
  start
  password="$(openssl rand -hex 24)"
  as_pg "$PG_PREFIX/bin/psql" -h "$PG_DATA" -p "$PG_PORT" -U postgres -v ON_ERROR_STOP=1 -q \
    -c "CREATE ROLE $DB_ROLE LOGIN PASSWORD '$password'" -c "CREATE DATABASE $DB_NAME OWNER $DB_ROLE"
  mkdir -p "$(dirname "$ENV_FILE")"
  umask 077
  printf 'DATABASE_URL=postgres://%s:%s@127.0.0.1:%s/%s\n' "$DB_ROLE" "$password" "$PG_PORT" "$DB_NAME" > "$ENV_FILE"
  echo "wrote $ENV_FILE (ignored by Git)"
}

start() {
  if as_pg "$PG_PREFIX/bin/pg_ctl" -D "$PG_DATA" status >/dev/null 2>&1; then echo "running"; else
    as_pg "$PG_PREFIX/bin/pg_ctl" -D "$PG_DATA" -l "$PG_DATA/server.log" -w -t 60 start >/dev/null
  fi
  "$PG_PREFIX/bin/pg_isready" -h 127.0.0.1 -p "$PG_PORT" -t 30
}

stop() { as_pg "$PG_PREFIX/bin/pg_ctl" -D "$PG_DATA" -m fast -w stop; }

status() {
  "$PG_PREFIX/bin/pg_isready" -h 127.0.0.1 -p "$PG_PORT"
  as_pg "$PG_PREFIX/bin/psql" -h "$PG_DATA" -p "$PG_PORT" -U postgres -Atc "SHOW server_version"
}

case "${1:-}" in
  build|init|start|stop|status) "$1" ;;
  *) echo "usage: $0 build|init|start|stop|status" >&2; exit 2 ;;
esac
