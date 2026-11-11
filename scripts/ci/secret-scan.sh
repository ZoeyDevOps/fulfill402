#!/usr/bin/env bash
# Secret-shape scan for CI (docs/CI_AND_RELEASE.md, PR workflow job 6).
#   scripts/ci/secret-scan.sh tracked       every tracked file at the checked-out commit
#   scripts/ci/secret-scan.sh bundle <dir>  a built static bundle (the replay)
# Prints path:line and nothing of the matched text. Exit 0 clean, 1 finding, 2 usage or scan error.
set -uo pipefail

SHAPES='f402_buyer_[0-9a-f]{64}|-{5}BEGIN [A-Z ]*PRIVATE KEY|ghp_[A-Za-z0-9]{36}|AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9]{20,}|0x[0-9a-fA-F]{130}|postgres(ql)?://[^:@/ ]+:[^@/ ]+@'

# Reviewed in docs/evidence/m7/authorship-and-tree-audit.md (B2): fixed fake values in tests and
# detector tables, a printf template, and one recorded throwaway password of a deleted disposable
# container. A new file with a matching shape fails the scan until it is reviewed and listed here.
REVIEWED=(
  ':!apps/api/test/integration/export.test.ts'
  ':!apps/web/test/unit/replay-bundle.test.ts'
  ':!docs/evidence/m4-scenarios.md'
  ':!packages/contracts/test/unit/safe-payload.test.ts'
  ':!packages/contracts/test/unit/trace.test.ts'
  ':!scripts/lab/test/doctor.test.ts'
  ':!scripts/m0/postgres17-native.sh'
  ':!spikes/m0/test/evidence.test.ts'
)

fail_scan() { echo "secret-scan: $1 failed" >&2; exit 2; }

case "${1:-}" in
  tracked)
    hits=$(git grep -nIE "$SHAPES" -- . "${REVIEWED[@]}" | cut -d: -f1,2)
    [ $? -gt 1 ] && fail_scan "git grep"
    if [ -n "$hits" ]; then
      echo "secret-scan: unreviewed secret shape at" >&2
      printf '%s\n' "$hits" >&2
      exit 1
    fi
    echo "secret-scan: tracked files clean"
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
  *)
    echo "usage: scripts/ci/secret-scan.sh tracked | bundle <dir>" >&2
    exit 2
    ;;
esac
