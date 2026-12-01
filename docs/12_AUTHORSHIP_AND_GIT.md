# 12 — Task branches and owner-authored integration

## Shared policy

Assistants may commit and push to their assigned task branch. Only Zoey may integrate changes into main, merge pull requests, or publish releases. Assistants must not push directly to main, force-push shared branches, or modify repository governance without an explicit task.

The bootstrap initial commit and push are reserved for Zoey. Follow [owner setup](OWNER_SETUP.md). Claude can commit milestone work to the assigned cloud task branch. Do not impersonate Zoey, change global Git identity, or rewrite shared history. Zoey wants to be the sole contributor attributed on the default branch for this original implementation.

## Attribution is separate from Git identity

Until 1 December 2026 the repository tracked a project settings file, `.claude/settings.json`, that set `attribution.commit` and `attribution.pr` to empty strings and `attribution.sessionUrl` to `false`, suppressing an assistant's generated commit/PR credit and session-link trailers. It was removed with the other agent-instruction files before publication ([docs/13](13_DECISIONS_AND_SOURCES.md), Agent-instruction surface removed). Such settings never set author/committer identity, make a cryptographic signature, hide app activity, or rewrite existing commits, so attribution is verified on the commits themselves (step 5 below).

Those keys and their project scope were checked against the official [settings reference](https://code.claude.com/docs/en/settings-reference#attribution) and [settings precedence](https://code.claude.com/docs/en/settings#settings-precedence) on 19 October 2026. Whatever tool produced a task branch, inspect the actual commit and PR text before integration; tool settings are not evidence of attribution.

During preparation, local/global Git name/email were unset, the public profile email was null, and `/user/emails` was inaccessible. For the subsequent owner-authorized initial publication, the exact address `299224361+ZoeyDevOps@users.noreply.github.com` was found on existing commits GitHub attributes to `ZoeyDevOps`, matching authenticated account ID `299224361`. Use that privacy-safe address with name `ZoeyDevOps`; do not use the personal email. For a new identity, select an exact account-associated address from [GitHub email settings](https://github.com/settings/emails), never invent one. Signing is separate and was not configured.

## Controlled integration — performed by Zoey

1. Review the finished Claude branch, its diff from the recorded base, HANDOFF, compatibility/test evidence, and Codex findings. Resolve findings on the task branch. Do not merge the Claude PR directly into main if it would introduce unwanted authorship.
2. Start with a clean owner checkout, fetch current main and the task branch, and create a fresh integration branch based on `origin/main`. Use a new integration branch name for each attempt. Replace the task branch name below with the exact assigned branch:

```powershell
git fetch origin
git status --short
git switch -c integration/m0 origin/main
git merge --squash origin/REPLACE_WITH_CLAUDE_TASK_BRANCH
git diff --cached --check
git diff --cached
```

3. Resolve any conflicts preserving current main, rerun the milestone's real checks, and review every staged path. Stop if the working tree was dirty or the branch scope/evidence is unexpected. `merge --squash` brings changes across without making the task commits ancestors.
4. Configure/verify the repository-local owner name and verified email as in [owner setup](OWNER_SETUP.md). Inspect `git var GIT_AUTHOR_IDENT` and `git var GIT_COMMITTER_IDENT`; environment overrides can defeat local settings. Create one owner-authored commit with an explicit message, avoiding auto-generated task commit bodies:

```powershell
git commit -m "Verify M0 SDK, database, and queue compatibility"
git show -s --format=fuller HEAD
git log -1 --format='%B'
git log -1 --format='%B' | git interpret-trailers --parse
git log origin/main..HEAD --format='%h | %an <%ae> | %cn <%ce>'
```

5. Confirm both author and committer are the selected owner identity, the message is accurate, and no unwanted `Co-authored-by`, `Signed-off-by`, `Generated-by`, `on-behalf-of`, or `Claude-Session` trailers/session URLs remain. Do not strip real human attribution or required third-party license notices. Push the integration branch yourself and review its PR.
6. Zoey integrates through the chosen repository merge process. Prefer a process that preserves the inspected owner-authored commit. A merge commit, rebase, or GitHub squash may create new metadata; inspect that result too. Clicking GitHub's squash button is not proof of the intended author, committer, email, or message. If main advances, reconcile against it and revalidate before integration.
7. After integration, inspect `origin/main` author/committer/message/trailers again. Close a superseded Claude PR without merging its history if necessary. Do not force-push shared branches or rewrite published history to repair attribution automatically.

## Repository and licensing boundaries

CODEOWNERS stays `@zoeydevops`; it does not alone enforce review. No contributor-list bot or automation that commits generated files to main. CI may run under GitHub Actions without becoming a code author. Review dependency changes through the same owner integration procedure.

Preserve [third-party notices](../THIRD_PARTY_NOTICES.md) and accurate attribution for accepted human contributions. PR author, app events, branch commits, and session activity can remain visible independently of default-branch commit attribution. GitHub's contributor UI can lag; a permanent single-contributor display cannot be guaranteed.

Primary references: [commit email association](https://docs.github.com/en/account-and-profile/how-tos/email-preferences/setting-your-commit-email-address), [contributors](https://docs.github.com/en/repositories/viewing-activity-and-data-for-your-repository/viewing-a-projects-contributors), [co-author trailers](https://docs.github.com/en/pull-requests/how-tos/commit-changes/creating-a-commit-with-multiple-authors).
