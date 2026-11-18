#!/usr/bin/env bash
# Secret-shape scan for CI (docs/CI_AND_RELEASE.md, PR workflow job 6).
#   scripts/ci/secret-scan.sh tracked       every tracked file at HEAD
#   scripts/ci/secret-scan.sh bundle <dir>  a built static bundle (the replay)
#   scripts/ci/secret-scan.sh selftest      synthetic controls: every shape detected, plain text ignored
#   scripts/ci/secret-scan.sh list          files with hits and their content hashes, for REVIEWED_FILES
# Prints path:line and never the matched text. Exit 0 clean, 1 finding, 2 usage or scan error.
#
# This is a backstop against accidental commits, not a secret detector. It earns its keep only if an
# exemption cannot be widened by editing the exempted file: that is why REVIEWED_FILES pins each file by
# its git blob hash. Any change to a reviewed file (an appended key body, a replaced value, one new line)
# changes the hash and the scan fails until a human reviews the file again.
set -uo pipefail

# Shapes:
#   - the two tokens the API mints (apps/api/src/auth.ts)
#   - provider formats, the two 0x payload sizes, a generic Bearer credential
#   - a credential assignment whatever the case of its name (DB_RUNTIME_PASSWORD=, operatorBootstrapCode:)
#   - a bare 32-to-64 character hex value alone on a line: what scripts/lab/init.ts writes for the
#     operator bootstrap code and the database passwords. A PEM key body is base64 and is NOT matched by
#     shape; it is covered instead by the file pins, since adding one changes a pinned file's hash
SHAPES='f402_session_[0-9a-f]{64}|f402_buyer_[0-9a-f]{64}|-{5}BEGIN [A-Z ]*PRIVATE KEY|ghp_[A-Za-z0-9]{36}|AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9]{20,}|0x[0-9a-fA-F]{130}|0x[0-9a-fA-F]{64}|postgres(ql)?://[^:@/ ]+:[^@/ ]+@|Bearer [A-Za-z0-9._-]{16,}|(password|secret|token|code)[^A-Za-z0-9_]{0,2}[:=]?[^0-9a-fA-F]{0,2}[0-9a-f]{32,64}|^[0-9a-f]{32,64}$'

# path:git-blob-hash of every tracked file that legitimately contains a shape. Classified row by row in
# docs/evidence/m7/authorship-and-tree-audit.md. Generate candidates with `secret-scan.sh list`, then read
# the file before pinning it; a pin says "this exact content was reviewed", nothing about future content.
REVIEWED_FILES=(
  "apps/api/test/integration/export.test.ts:f4003c9c11491c7740ac137ccbb54c833f3155dc"
  "apps/api/test/integration/startup.test.ts:5dc64e86a0fd69f4b9296ece46a1cbfd5d1ae912"
  "apps/web/test/unit/replay-bundle.test.ts:6eb0888b14fad2a5a299777983df54b5da1bdcbd"
  "docs/evidence/m4-scenarios.md:0d527b425547401868cd3e20a98448f0aca637f1"
  "fixtures/expected-report.sha256:019be14558560c99f55b8625a965a9e8b91dcb67"
  "packages/contracts/test/unit/safe-payload.test.ts:d91a2cf0419cf287d66942a311b979715ca3b053"
  "packages/contracts/test/unit/trace.test.ts:227f612c45eda5a3da8a114edee7b72c3e6b5622"
  "packages/db/test/unit/migrations.test.ts:0ec86c41d54b7da8a78d0f8448b39b566eaf71c2"
  "packages/payments/src/chain-evidence.ts:89db9122df25294ac2a1a7fbda60a6e768af3c4c"
  "scripts/lab/test/doctor.test.ts:f8d00b38a92f9ba8360b6adb8a748a27f4c4ce45"
  "scripts/m0/postgres17-native.sh:e36c02b178119156447fe8c414cd695958b8116c"
  "spikes/m0/test/evidence.test.ts:851e42e03a78ce0e0e6e3e3e3b90d940b424e172"
)

fail_scan() { echo "secret-scan: $1 failed" >&2; exit 2; }
blob_of() { git hash-object -- "$1" 2>/dev/null || git rev-parse --verify -q "HEAD:$1"; }

reviewed_path() {
  local path=$1 entry
  for entry in "${REVIEWED_FILES[@]}"; do
    if [ "${entry%%:*}" = "$path" ]; then
      if [ "${entry##*:}" != "$(blob_of "$path")" ]; then
        echo "secret-scan: reviewed file changed since review: $path" >&2
        echo "secret-scan: review it again and update its hash in REVIEWED_FILES" >&2
        return 1
      fi
      return 0
    fi
  done
  return 2
}

case "${1:-}" in
  tracked)
    raw=$(git grep -niIE "$SHAPES" -- .)
    [ $? -gt 1 ] && fail_scan "git grep"
    unreviewed=""
    while IFS= read -r hit; do
      [ -z "$hit" ] && continue
      path=${hit%%:*}
      rest=${hit#*:}
      line=${rest%%:*}
      reviewed_path "$path"
      case $? in
        0) continue ;;
        1) exit 2 ;;
        *) unreviewed="$unreviewed$path:$line"$'\n' ;;
      esac
    done <<< "$raw"
    if [ -n "$unreviewed" ]; then
      echo "secret-scan: unreviewed secret shape at" >&2
      printf '%s' "$unreviewed" >&2
      exit 1
    fi
    echo "secret-scan: tracked files clean (every match is in a content-pinned reviewed file)"
    ;;
  list)
    git grep -liIE "$SHAPES" -- . | sort -u | while IFS= read -r path; do
      printf '  "%s:%s"\n' "$path" "$(blob_of "$path")"
    done
    ;;
  bundle)
    dir="${2:-}"
    if [ -z "$dir" ] || [ ! -f "$dir/index.html" ]; then echo "secret-scan: no built bundle at '$dir'" >&2; exit 2; fi
    hits=$(grep -rniIE "$SHAPES" "$dir" | cut -d: -f1,2)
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
    # Synthetic controls from repeated characters; literals split with an empty quoted pair so this file
    # never contains a shape itself.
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
      "DB_""RUNTIME_PASSWORD=$hex64"
      "operator_""BootstrapCode=$boot32"
      "{\"code\":\"$boot32\"}"
      "pass""word=$hex64"
      "DB_""RUNTIME_PASSWORD='$hex64'"
      "dB_""rUnTiMe_PaSsWoRd=$hex64"
      "Bear""er abcdefghijklmnopqrstuvwxyz"
      "$hex64"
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
      "  sha256: 3f2b"
    )
    bad=0
    for sample in "${positives[@]}"; do
      printf '%s\n' "$sample" | grep -qiE "$SHAPES" || { echo "secret-scan: selftest missed a shape" >&2; bad=1; }
    done
    for sample in "${negatives[@]}"; do
      printf '%s\n' "$sample" | grep -qiE "$SHAPES" && { echo "secret-scan: selftest flagged plain text" >&2; bad=1; }
    done
    [ "$bad" -ne 0 ] && exit 1
    echo "secret-scan: selftest ${#positives[@]} shapes detected, ${#negatives[@]} plain-text controls ignored"
    ;;
  *)
    echo "usage: scripts/ci/secret-scan.sh tracked | bundle <dir> | selftest | list" >&2
    exit 2
    ;;
esac
