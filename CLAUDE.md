@AGENTS.md

# Claude Code entry point

AGENTS.md is the shared authority. Read [HANDOFF.md](HANDOFF.md) for current state and the next assignment, then [START_HERE.md](START_HERE.md), [MASTER_PROMPT.md](MASTER_PROMPT.md), and the assigned gate in [the playbook](docs/08_BUILD_PLAYBOOK.md).

For the first task use [M0](docs/tasks/M0_CLAUDE_TASK.md): read the numbered architecture documents, [toolkit](docs/TOOLKIT.md), [cloud guide](docs/CLAUDE_CLOUD.md), and [assistant workflow](docs/ASSISTANT_WORKFLOW.md). Later tasks must read the contracts for the files they affect; payment/order/queue/result/event work always requires docs 03 and 04.

Implement only the assigned milestone. Make routine in-scope decisions and record material decisions in docs/13_DECISIONS_AND_SOURCES.md. Escalate scope or guarantee changes, destructive data actions, extra spending, or an incompatible required stack; finish independent work while documenting blockers.

Run actual available checks and the milestone evidence checks. Record commands, results, skipped checks, safe evidence paths, branch/revision, and one next task in HANDOFF.md; update milestone/backlog status honestly. Never present a planned command as passed.

Commit/push only the assigned task branch; never main or a shared branch by force. Zoey integrates into main, merges, and releases. Follow [owner integration](docs/12_AUTHORSHIP_AND_GIT.md); do not impersonate Zoey or add generated attribution. The initial bootstrap commit/push remain Zoey's actions. Stop after the assigned milestone and return a reviewable handoff.
