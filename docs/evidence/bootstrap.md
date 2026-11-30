# Repository bootstrap evidence

Date: 19 October 2026. Boundary: documentation, configuration, repository relocation, and empty private GitHub setup. This is not M0 evidence or an independent implementation audit.

## Inspected baseline
43 planning/configuration/template/fixture files under `C:\Users\Zoey\Projects\x402\Fulfill402-Project-Kit\Fulfill402`. No root/ancestor/nested Git repository, existing remotes, application manifests, lockfile, executable application, or workflow was found. Applicable instructions and all planning documents were read. A byte-preserving baseline snapshot was kept outside the repository in the the independent reviewer task's `work/baseline` for comparison.

The root relocation is collision-checked, rejects reparse points and nested `.git`, verifies source hashes against that baseline, moves children using literal resolved paths inside the named workspace, and removes only the now-empty packaging directories. No history existed to rewrite. No source file is discarded.

## Official documentation verified
- [the implementation environment attribution settings](https://code.claude.com/docs/en/settings-reference#attribution): empty `attribution.commit` / `attribution.pr` and Boolean `attribution.sessionUrl: false`. Read the official Markdown reference directly when the browser fetch of its HTML failed.
- [Project settings scope and precedence](https://code.claude.com/docs/en/settings#settings-precedence).
- [CLAUDE.md import of AGENTS.md](https://code.claude.com/docs/en/memory#share-one-file-with-other-coding-tools).
- [Cloud connection](https://code.claude.com/docs/en/web-quickstart) and [environment requirements](https://code.claude.com/docs/en/cloud-environments).
- [GitHub branch controls](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches).

## Repository access
Git 2.51.2.windows.1 and GitHub CLI 2.96.0 were available. `gh auth status` / `gh api user` established the `ZoeyDevOps` login. Repository lookup returned not found before creation; `gh repo create zoeydevops/fulfill402 --private --description ...` succeeded. Follow-up inspection confirmed private, empty, ADMIN. The rulesets request returned HTTP 403 requiring a plan upgrade or public visibility; no rules were enabled and visibility remained private. No email access scope was added.

## Preparation validation results (before initial publication)
- `python work/validate_bootstrap.py C:\Users\Zoey\Projects\x402` (validator retained in the external the independent reviewer task workspace): 49 UTF-8 files; all 43 original files retained, 6 added, 20 edited; no validation errors.
- Parsed both JSON files, including the new the implementation environment settings; checked the exact attribution keys/value types and the root `@AGENTS.md` import.
- Checked 69 relative Markdown links including local anchors, and balanced Markdown fences. Future paths such as compatibility evidence, manifests, Compose, and runtime scripts are explicitly identified as M0/M1/M7 deliverables rather than existing files.
- Searched for superseded blanket commit/push prohibitions and reviewed the instruction diff. The bootstrap-only exception, task-branch permissions, milestone stop boundary, and owner integration now agree.
- Checked secret-like filenames and common token/private-key patterns with no matches. Manually reviewed added settings/docs; no credentials were introduced. This is a scoped bootstrap check, not a security certification.
- Confirmed all four fixture files, LICENSE, THIRD_PARTY_NOTICES, CODEOWNERS, and the core architecture/state/API/security/test/UI contracts are byte-identical to the baseline (13 files). Verified the CSV hash embedded in the report and the golden report SHA-256: `345bffa8eed15f8253fb77cd5fc8b90a9eef316885879fa281b0b2f6f044316f`.
- `git -c core.autocrlf=false -c core.safecrlf=false diff --no-index --check -- work/baseline work/prepared`: no whitespace diagnostics; no-index reports differences with exit 1. Reviewed the content diff against the original package because the repository has no HEAD yet.
- Verified actual root, `main` symbolic HEAD, empty index, no refs/commits, one root `.git`, absent old packaging wrapper, correct origin, and an empty private GitHub remote. No staging or publishing occurred.
- Verified ignore rules for `.env`, `.env.test`, `.local/private.json`, `.claude/settings.local.json`, `CLAUDE.local.md`, and private-key extensions; shared `.claude/settings.json` and `.env.example` remain eligible for tracking.

Local Node v24.19.0/Python 3.13.14 were observed for bootstrap tooling only. No the implementation environment cloud session, dependency install, SDK compilation, Postgres/queue execution, application test, CI run, or testnet settlement was performed or reported as passed.

## Original preparation scope preserved
No complete stack installation, application code, CI workflow, speculative service setup script, Git commit/push, PR, merge, release, or publication. Core state, architecture, API, security, testing, and fixture contracts remain unchanged; the payment evidence paragraph only clarifies the existing M0 funded-proof deferral. The original package review is retained as a historical record.

## Subsequent owner-authorized initial publication
After preparation, Zoey explicitly requested execution of the initial commit/push and asked to keep her personal email private. GitHub commit search found the exact existing identity `ZoeyDevOps <299224361+ZoeyDevOps@users.noreply.github.com>` already mapped to that account; `gh api user` independently confirmed ID `299224361`. This identity is used locally for both author and committer without changing global Git settings, account privacy, or token scopes. The personal address is not stored in project files or Git metadata.

All 49 files were staged and the bootstrap validation rerun. The full initial staged whitespace check reports inherited blank final lines and intentional Markdown hard-break spaces, since every file is new to Git. A separate check ignoring only those two formatting categories passed. No fixture or architecture content was changed to suppress those warnings. The original preparation record above remains historical; inspect the repository's commit and remote refs for publication state. M0 has not been started.
