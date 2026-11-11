#!/usr/bin/env bash
# Secret-shape scan for CI (docs/CI_AND_RELEASE.md, PR workflow job 6).
#   scripts/ci/secret-scan.sh tracked       every tracked file at the checked-out commit
#   scripts/ci/secret-scan.sh bundle <dir>  a built static bundle (the replay)
#   scripts/ci/secret-scan.sh selftest      synthetic controls: every shape is detected, plain text is not
#   scripts/ci/secret-scan.sh list          the current matches as review keys (path:line:sha), for REVIEWED
# Prints path:line and nothing of the matched text. Exit 0 clean, 1 finding, 2 usage or scan error.
set -uo pipefail

# Every credential shape this application or its dependencies can emit.
#   - the two tokens the API mints (apps/api/src/auth.ts)
#   - the five secrets the lab generates (scripts/lab/lib/files.ts): 64-hex database passwords, a 32-hex
#     operator bootstrap code, and the buyer token
#   - provider formats, the two 0x payload sizes, and a generic Bearer credential
SHAPES='f402_session_[0-9a-f]{64}|f402_buyer_[0-9a-f]{64}|-{5}BEGIN [A-Z ]*PRIVATE KEY|ghp_[A-Za-z0-9]{36}|AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9]{20,}|0x[0-9a-fA-F]{130}|0x[0-9a-fA-F]{64}|postgres(ql)?://[^:@/ ]+:[^@/ ]+@|(operator_bootstrap_code|db_runtime_password|db_migrator_password|postgres_superuser_password)[^0-9a-f]{0,4}[0-9a-f]{32,64}|Bearer [A-Za-z0-9._-]{16,}'

# Reviewed matches are bound to the matched CONTENT, not to a line number: each entry is
# path:line:sha256(matched-text)[0..16]. Appending a second credential to a reviewed line changes or adds a
# match, which produces a key that is not on this list, so the scan fails. Generate candidates with
# `secret-scan.sh list`, read every one, then paste the keys here.
REVIEWED_MATCHES=(
  "apps/api/test/integration/export.test.ts:45:03999e97af5688e7"          # PEM header, sanitizer fixture
  "apps/web/test/unit/replay-bundle.test.ts:23:748063f053ccc033"          # fixed dummy DATABASE_URL fixture
  "docs/evidence/m4-scenarios.md:10:f08963b3106ab5f0"                     # throwaway password, deleted container
  "packages/contracts/test/unit/safe-payload.test.ts:13:03999e97af5688e7" # PEM header fixture
  "packages/contracts/test/unit/trace.test.ts:150:03999e97af5688e7"       # PEM header reject fixture
  "packages/contracts/test/unit/trace.test.ts:158:1a5d44a2dca19669"       # fake AKIA reject fixture
  "packages/payments/src/chain-evidence.ts:5:9fb35e9e445a60fe"            # ERC-20 Transfer topic (public)
  "packages/payments/src/chain-evidence.ts:6:237f02594b72aebf"            # EIP-3009 AuthorizationUsed topic (public)
  "scripts/lab/test/doctor.test.ts:17:7c0dc0ae7497c357"                   # leaked-URL LEAK fixture
  "scripts/m0/postgres17-native.sh:62:602e293cae5d843b"                   # printf template, not a value
  "spikes/m0/test/evidence.test.ts:78:eafe105353bf036d"                   # URL-with-credentials fixture
  "spikes/m0/test/evidence.test.ts:79:03999e97af5688e7"                   # PEM-block fixture
)

fail_scan() { echo "secret-scan: $1 failed" >&2; exit 2; }

# sha256 of the matched text, first 16 hex. The text itself is never printed or stored.
match_key() { printf '%s' "$1" | sha256sum | cut -c1-16; }

# Splits "path:line:matched text" (git grep -o) into path, line and matched text.
split_hit() {
  hit_path=${1%%:*}
  local rest=${1#*:}
  hit_line=${rest%%:*}
  hit_text=${rest#*:}
}

reviewed() {
  local key=$1 candidate
  for candidate in "${REVIEWED_MATCHES[@]}"; do
    [ "$key" = "$candidate" ] && return 0
  done
  return 1
}

case "${1:-}" in
  tracked|list)
    raw=$(git grep -nIoE "$SHAPES" -- .)
    [ $? -gt 1 ] && fail_scan "git grep"
    unreviewed=""
    while IFS= read -r raw_hit; do
      [ -z "$raw_hit" ] && continue
      split_hit "$raw_hit"
      key="$hit_path:$hit_line:$(match_key "$hit_text")"
      if [ "${1:-}" = "list" ]; then
        printf '%s\n' "$key"
      elif ! reviewed "$key"; then
        unreviewed="$unreviewed$hit_path:$hit_line"$'\n'
      fi
    done <<< "$raw"
    [ "${1:-}" = "list" ] && exit 0
    if [ -n "$unreviewed" ]; then
      echo "secret-scan: unreviewed secret shape at" >&2
      printf '%s' "$unreviewed" >&2
      exit 1
    fi
    echo "secret-scan: tracked files clean (every match matched a reviewed content key)"
    ;;
  bundle)
    dir="${2:-}"
    if [ -z "$dir" ] || [ ! -f "$dir/index.html" ]; then echo "secret-scan: no built bundle at '$dir'" >&2; exit 2; fi
    hits=$(grep -rnIE "$SHAPES" "$dir" | cut -d: -f1,2)
    [ $? -gt 1 ] && fail_scan "grep"
    lab=$(grep -rl 'lab-controls' "$dir")
    [ $? -gt 1 ] && fail_scan "grep"
    maps=$(find "$dir" -name '*.map') || fail_scan "find"
    if [ -n "$hits$maps$lab" ]; then
      echo "secret-scan: bundle findings" >&2
      [ -n "$hits" ] && printf 'secret shape at %s\n' "$hits" >&2
      [ -n "$maps" ] && printf 'source map %s\n' "$maps" >&2
      [ -n "$lab" ] && printf 'lab controls in %s\n' "$lab" >&2
      exit 1
    fi
    echo "secret-scan: bundle $dir clean (no secret shape, no source map, no lab controls)"
    ;;
  selftest)
    # Synthetic controls built from repeated characters, so no real value is ever embedded. Each positive
    # control must be detected; each negative control must not be. Literals are split with an empty quoted
    # pair so this file's own text never contains a shape.
    hex64=$(printf 'ab%.0s' $(seq 1 32))
    hex130=$(printf 'cd%.0s' $(seq 1 65))
    key64=$(printf 'e%.0s' $(seq 1 64))
    boot32=$(printf 'f%.0s' $(seq 1 32))
    positives=(
      "f402_""session_$hex64"
      "f402_""buyer_$hex64"
      "-----BEGIN ""RSA PRIVATE KEY-----"
      "ghp_""$(printf 'A%.0s' $(seq 1 36))"
      "AKIA""$(printf 'B%.0s' $(seq 1 16))"
      "sk-""$(printf 'c%.0s' $(seq 1 25))"
      "0x""$hex130"
      "0x""$key64"
      "post$(printf 'gres')://someone:a-password@127.0.0.1:5432/db"
      "operator_""bootstrap_code=$boot32"
      "db_""runtime_password=$hex64"
      "Bear""er abcdefghijklmnopqrstuvwxyz"
    )
    negatives=(
      "f402_session_short"
      "f402_buyer_$(printf 'ab%.0s' $(seq 1 16))"
      "0xdeadbeef"
      "AKIA1234"
      "no credential appears on this line"
      "postgres://127.0.0.1:5432/db"
      "operator_bootstrap_code="
      "maxAgeSeconds: 3600"
    )
    bad=0
    for sample in "${positives[@]}"; do
      printf '%s\n' "$sample" | grep -qE "$SHAPES" || { echo "secret-scan: selftest missed a shape" >&2; bad=1; }
    done
    for sample in "${negatives[@]}"; do
      printf '%s\n' "$sample" | grep -qE "$SHAPES" && { echo "secret-scan: selftest flagged plain text" >&2; bad=1; }
    done
    [ "$bad" -ne 0 ] && exit 1
    echo "secret-scan: selftest ${#positives[@]} shapes detected, ${#negatives[@]} plain-text controls ignored"
    ;;
  *)
    echo "usage: scripts/ci/secret-scan.sh tracked | bundle <dir> | selftest | list" >&2
    exit 2
    ;;
esac
