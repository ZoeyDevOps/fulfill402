# Owner setup and initial push

## Original preparation snapshot — 19 October 2026

The following records the state before Zoey subsequently authorized the initial commit/push. See the current publication identity below and HANDOFF.md; do not treat the original empty/index state as the current Git state.

- Intended and prepared local root: a single checkout directory (recorded at the time as the author's `x402` folder).
- GitHub: [ZoeyDevOps/fulfill402](https://github.com/ZoeyDevOps/fulfill402), private, empty, authenticated owner has ADMIN access.
- Local Git is initialized on unborn `main`, with `origin` pointing to `https://github.com/ZoeyDevOps/fulfill402.git`. No commit, staging, push, merge, release, or publication is performed by bootstrap.
- No verified Git author email is available. The authenticated login is `ZoeyDevOps`; public profile name/email are null, and local/global Git name/email are unset. `/user/emails` was unavailable with the current token. No scopes or account settings were changed.
- No branch protection is enabled by bootstrap. The rulesets API returned HTTP 403: upgrade to GitHub Pro or make the repository public to enable that feature. Keep this repository private as requested. Owner review is currently a procedural control.

## Current publication identity and authorization

Zoey explicitly requested that Codex execute the initial commit and push on her behalf. Use the confirmed repository-local identity `ZoeyDevOps <299224361+ZoeyDevOps@users.noreply.github.com>` for both author and committer. The exact noreply address was observed on existing GitHub commits associated with this account, and its account ID matches `gh api user`. The personal email must not be used or copied into repository files. This is a one-time initial publication authorization, not permission for later assistant pushes to main. Inspect Git refs to confirm publication before connecting Claude.

## Initial commit and push — reference procedure

These commands document the initial process. Do not repeat an initial commit once main has been published. The confirmed noreply identity above replaces the earlier missing-email prompt for this checkout.
Open PowerShell. First inspect the files and private remote:

```powershell
Set-Location -LiteralPath 'C:\path\to\x402'
git status --short --branch
git remote -v
gh repo view zoeydevops/fulfill402 --json nameWithOwner,isPrivate,isEmpty,url
```

Copy your exact verified email or the exact GitHub-provided noreply address from [email settings](https://github.com/settings/emails). Enter it below; no address is supplied or inferred. Your authenticated login is a usable commit name, not a verified legal/display name:

```powershell
$ownerGitName = Read-Host 'Commit name (enter ZoeyDevOps to use your GitHub login)'
$ownerGitEmail = Read-Host 'Exact verified GitHub email or account-provided noreply address'
if ([string]::IsNullOrWhiteSpace($ownerGitName) -or [string]::IsNullOrWhiteSpace($ownerGitEmail)) { throw 'Both identity values are required' }
git config --local user.name "$ownerGitName"
git config --local user.email "$ownerGitEmail"
git var GIT_AUTHOR_IDENT
git var GIT_COMMITTER_IDENT
```

Read both outputs. Resolve any unexpected environment override before proceeding. Do not invent signatures or enable signing without a working owner key.

Stage the reviewed bootstrap paths explicitly (not private runtime state):

```powershell
git add -- .editorconfig .gitattributes .github .gitignore CHANGELOG.md CONTRIBUTING.md HANDOFF.md LICENSE MASTER_PROMPT.md PACKAGE_REVIEW.md README.md SECURITY.md START_HERE.md THIRD_PARTY_NOTICES.md docs fixtures
git diff --cached --check
git diff --cached --stat
git diff --cached
git status --short
```

The bootstrap commit also staged `.claude/settings.json`, `AGENTS.md` and `CLAUDE.md`. They were removed before publication ([docs/13](13_DECISIONS_AND_SOURCES.md), Agent-instruction surface removed), so the command above lists only paths that still exist.

Review secrets, notices, filenames, and scope. Stop on unexpected files or errors. Then:

```powershell
git commit -m "Bootstrap Fulfill402 planning and Claude cloud workflow"
git show -s --format=fuller HEAD
git log -1 --format='%B'
git log -1 --format='%B' | git interpret-trailers --parse
```

Confirm your selected author and committer, and no unwanted attribution/session trailers. Recheck that the remote is still empty before the first push:

```powershell
gh repo view zoeydevops/fulfill402 --json isEmpty,isPrivate
git ls-remote --heads origin
```

If any remote history has appeared, stop and inspect it; do not force-push or overwrite it. If still empty/private and the commit is correct:

```powershell
git push -u origin main
gh repo view zoeydevops/fulfill402 --json nameWithOwner,isPrivate,defaultBranchRef
```

The initial push is an owner action explicitly reserved by the bootstrap request. Keep the repository private. The M0 brief issued after it is kept as a historical record in [the M0 task](tasks/M0_CLAUDE_TASK.md). Task branches are integrated through [controlled owner integration](12_AUTHORSHIP_AND_GIT.md).

## Main-branch controls for one maintainer

After main exists, inspect Settings → Rules → Rulesets or Settings → Branches. Private-repository enforcement depends on the account plan; the API currently rejects rulesets for this repository. No enforcement is claimed. Do not change visibility to obtain it.

When supported and explicitly configured by Zoey:

- Target `main`; prevent deletion and force pushes.
- Require a PR with **zero required approving reviews**, so the sole maintainer is not blocked by an impossible external approval. Do not require a separate CODEOWNER approval. CODEOWNERS documents ownership; it does not enforce it alone.
- Require conversation resolution. Restrict integration/bypass to the owner where supported; exclude the Claude app/assistant credentials from a bypass. Verify effective permissions, since a credential acting as the owner can inherit owner privileges.
- Require status checks only after real workflows exist and their exact check names have run successfully. There are no checks to require at bootstrap. At M7 use the implemented checks in [CI_AND_RELEASE.md](CI_AND_RELEASE.md): formatting/lint/typecheck, unit, real Postgres integration/scenarios, build, Playwright smoke, and secret scan. Funded testnet evidence remains a separate owner gate.
- Choose a merge method consistent with the inspected owner-authored integration commit. Review any GitHub-generated metadata. Avoid enabling linear-history requirements unless the chosen merge procedure satisfies them.

Until enforcement is available, Zoey alone integrates, reviews every diff/evidence/commit, and leaves assistants on assigned task branches. Reverify repository settings after any plan or permissions change. See GitHub's [protected-branch documentation](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches).
