# Fabricated-evidence audit — the recorded evidence set at `c02d96c`

Checklist line: "No fake chain hash or fabricated benchmark enters documentation." This records what was
checked, how, and what a check of this kind cannot establish.

## Method

Read-only. A script walked every JSON file under `docs/evidence/`, collected each `revision`, `commit` or
`commit_sha` value, and asked git whether that commit exists and whether it is an ancestor of `HEAD`:

```bash
git cat-file -e "<sha>^{commit}"        # does the claimed revision exist at all
git merge-base --is-ancestor "<sha>" HEAD   # is it part of this branch's history
```

## Result

| Measure                                                     |                    Count |
| ----------------------------------------------------------- | -----------------------: |
| Evidence JSON files walked                                  |                       36 |
| `revision` / `commit` claims found                          |                       11 |
| Claims whose commit does not exist                          |                    **0** |
| Claims whose commit exists but is not an ancestor of `HEAD` |                    **1** |
| Distinct revisions claimed                                  | 2 (`8e2c65f`, `0b24d7c`) |

The single non-ancestor claim is `docs/evidence/m1/independent-review.json` → `linux.revision =
0b24d7c64cbc07e4a25f91d8635e056ba5a19df9`. That commit was the tip of `origin/task/m1-foundation`, the task branch on which the independent Linux
review of M1 was performed; it was never merged into `main` under that sha because the owner integrated the
work as a separate commit. **The branch has since been deleted (18 November 2026), so no branch points at
`0b24d7c`; GitHub can still serve the commit by its exact id until it garbage-collects it.** The same M1
code is on `main` at `e141aa9`: `git diff 0b24d7c e141aa9 -- apps packages
scripts Dockerfile compose.yaml pnpm-lock.yaml fixtures` is empty.

## What this audit establishes

- No evidence document names a commit that does not exist in this repository **among the JSON fields this pass
  scanned** (`revision`, `commit`, `commit_sha`). Markdown evidence, and JSON fields with other names, are
  outside it: a later check of `docs/evidence/m0-integration.json` found a `testedTree` id that exists in no
  repository, which this scan's key filter could not see. That record now marks the field unknown.
- No evidence document names a revision from unrelated history.
- Only two distinct commits are claimed: `8e2c65f`, cited both abbreviated and in full by the M6a scenarios and
  the M6b replay, and `0b24d7c` for the M1 Linux review. The earlier version of this document counted three
  because it treated a seven-character abbreviation and its forty-character form as different revisions; the
  script now resolves each claim to a full commit before counting.

## What it cannot establish

- **That a recorded digest was produced by the artifact it names.** Values such as `resultSha256`,
  `datasetSha256`, container image digests and the walkthrough's `sha256` cannot be re-derived here without
  the original inputs; the audit confirms they are well-formed and that the documents agree with each other,
  not that every measurement is true. Where a digest is checkable against a committed file — the walkthrough
  recording — the authorship audit verifies it (`f647e792…b0cd`, 13 187 727 bytes).
- **That a timing was measured rather than estimated.** Durations are one-host wall-clock numbers; the M6b
  evidence already separates recorded media duration from wall clock and says which is which.
- **That an untested claim is true.** A statement with no command behind it is caught by review, not by this
  script; the launch checklist's "not run" lists exist for that reason.

## Known items carried, not hidden

- `docs/evidence/m4-scenarios.md:10` records a throwaway PostgreSQL password for a container that no longer
  exists. It is classified in the authorship audit (B2, F7) and is an owner decision: replace it with a
  placeholder or leave the record as it is.
- Four remote branches carried 12 assistant-authored commits from the M0/M1/M3 work (authorship audit A7, F1).
  None is in `main`'s history. **The four branches were deleted on 18 November 2026.**

## Conclusion

No fabricated chain hash, revision or benchmark was found in the evidence set. The claim is limited to the
checks above; it does not certify the measurements themselves.
