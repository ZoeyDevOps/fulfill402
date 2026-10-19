# Assistant workflow

## Responsibilities
- Claude: primary implementation, one assigned milestone at a time, on its task branch.
- Codex: bootstrap, independent reviews, local verification, and troubleshooting.
- Zoey: final decisions, owner-authored integration into main, merges, and releases.

[AGENTS.md](../AGENTS.md) is the shared source of instructions. Run these roles in separate sessions; no automatic subagents are required. Only one session edits the active milestone. A milestone assignment authorizes routine reversible implementation and compatibility choices inside its scope without repeated confirmation.

## First builder message
Paste [the M0 assignment](tasks/M0_CLAUDE_TASK.md). It includes the reading list, evidence, and stop boundary. See [cloud setup](CLAUDE_CLOUD.md) before starting.

## Independent review prompt
“Review the completed Fulfill402 task branch against its recorded base and active milestone. Read HANDOFF.md and the scope/payment/state contracts. Do not edit files or run Git mutations. Find concrete failures in order identity, authorization binding, ambiguous settlement, outbox admission, attempt fencing, event ordering, access control, secret handling, and evidence. Give severity, path, reproduction, and minimal correction. Distinguish demonstrated bugs from questions.”

## Resume prompt
“Continue the assigned Fulfill402 milestone from HANDOFF.md. Inspect files, branch, and Git status first. Preserve completed work, the task-branch policy in AGENTS.md, and fixed v1 scope. Execute the next unblocked in-scope task, update evidence/handoff, and stop at the assigned milestone boundary.”

## End of every session
Record behavior, exact paths, branch/base/revision when available, checks actually run, safe evidence files, blocked checks, decisions changed, and one next task. Use trailer-free commit/PR text. Reviewers return findings; the implementation owner corrects them and reruns relevant checks. Agreement between models is not test evidence.

Zoey reviews the completed branch and [integrates its changes](12_AUTHORSHIP_AND_GIT.md) through a fresh owner-authored squash commit. Before integration, walk through why a timeout cannot cause a new authorization, paid admission cannot disappear before queueing, and stale workers cannot overwrite results. Starting the next milestone requires Zoey's next assignment.
