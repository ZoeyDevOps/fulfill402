#!/usr/bin/env bash
# Secret-shape scan for CI (docs/CI_AND_RELEASE.md, PR workflow job 6).
#   scripts/ci/secret-scan.sh tracked       every tracked file at the checked-out commit
#   scripts/ci/secret-scan.sh bundle <dir>  a built static bundle (the replay)
#   scripts/ci/secret-scan.sh selftest      synthetic controls: every shape is detected, plain text is not
# Prints path:line and nothing of the matched text. Exit 0 clean, 1 finding, 2 usage or scan error.
set -uo pipefail

# Every credential shape this application or its dependencies can emit. The operator session token and the
# buyer token are the two the app mints itself (apps/api/src/auth.ts); the rest are provider formats and the
# x402 payload sizes. Two 0x forms: the 130-hex x402 payload and a bare 32-byte (64-hex) private key.
SHAPES='f402_session_[0-9a-f]{64}|f402_buyer_[0-9a-f]{64}|-{5}BEGIN [A-Z ]*PRIVATE KEY|ghp_[A-Za-z0-9]{36}|AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9]{20,}|0x[0-9a-fA-F]{130}|0x[0-9a-fA-F]{64}|postgres(ql)?://[^:@/ ]+:[^@/ ]+@'

# Reviewed matches, exact path:line, each classified in docs/evidence/m7/authorship-and-tree-audit.md (B2).
# A match on any other line is unreviewed and fails the scan. Exempting a whole file would let a real
# credential arrive unnoticed, which is why this list is line-precise.
REVIEWED_MATCHES=(
  "apps/api/test/integration/export.test.ts:45"            # PEM header in a sanitizer fixture, no key body
  "apps/web/test/unit/replay-bundle.test.ts:23"            # fixed dummy DATABASE_URL in the SEEDED constant
  "docs/evidence/m4-scenarios.md:10"                       # throwaway password of a deleted disposable container
  "packages/contracts/test/unit/safe-payload.test.ts:13"   # fixed PEM-header fixture
  "packages/contracts/test/unit/trace.test.ts:150"         # PEM-header element of the validator's reject fixtures
  "packages/contracts/test/unit/trace.test.ts:158"         # fake AKIA id in the same fixture array
  "packages/payments/src/chain-evidence.ts:5"              # public ERC-20 Transfer event topic (keccak256)
  "packages/payments/src/chain-evidence.ts:6"              # public EIP-3009 AuthorizationUsed event topic
  "scripts/lab/test/doctor.test.ts:17"                     # LEAK fixture proving the doctor reports a leaked URL
  "scripts/m0/postgres17-native.sh:62"                     # printf template, not a value
  "spikes/m0/test/evidence.test.ts:78"                     # URL-with-credentials fixture
  "spikes/m0/test/evidence.test.ts:79"                     # PEM-block fixture
)

fail_scan() { echo "secret-scan: $1 failed" >&2; exit 2; }

reviewed() {
  local hit=$1 candidate
  for candidate in "${REVIEWED_MATCHES[@]}"; do
    [ "$hit" = "$candidate" ] && return 0
  done
  return 1
}

# Keeps only the path:line hits that are not on the reviewed list.
partition() {
  local raw=$1 hit unreviewed=""
  while IFS= read -r hit; do
    [ -z "$hit" ] && continue
    reviewed "$hit" || unreviewed="$unreviewed$hit"$'\n'
  done <<< "$raw"
  printf '%s' "$unreviewed"
}

case "${1:-}" in
  tracked)
    raw=$(git grep -nIE "$SHAPES" -- . | cut -d: -f1,2)
    [ $? -gt 1 ] && fail_scan "git grep"
    hits=$(partition "$raw")
    if [ -n "$hits" ]; then
      echo "secret-scan: unreviewed secret shape at" >&2
      printf '%s' "$hits" >&2
      exit 1
    fi
    echo "secret-scan: tracked files clean (${#REVIEWED_MATCHES[@]} reviewed matches, none unreviewed)"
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
    # control must be detected; each negative control must not be.
    hex64=$(printf 'ab%.0s' $(seq 1 32))
    hex130=$(printf 'cd%.0s' $(seq 1 65))
    key64=$(printf 'e%.0s' $(seq 1 64))
    # Each literal is split with an empty pair of quotes, so this file's text never contains a shape and
    # the tracked scan does not have to exempt the scanner itself.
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
    )
    negatives=(
      "f402_session_short"
      "f402_buyer_$(printf 'ab%.0s' $(seq 1 16))"
      "0xdeadbeef"
      "AKIA1234"
      "no credential appears on this line"
      "postgres://127.0.0.1:5432/db"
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
    echo "usage: scripts/ci/secret-scan.sh tracked | bundle <dir> | selftest" >&2
    exit 2
    ;;
esac
