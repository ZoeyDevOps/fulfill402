# 11 — GitHub launch checklist

**Repository:** [ZoeyDevOps/fulfill402](https://github.com/ZoeyDevOps/fulfill402), created empty and private during bootstrap.
**Target first release:** v0.1.0 after all blocking gates pass.  
**Current status:** bootstrap prepared; application implementation pending. Only directly verified repository setup items are checked. See [HANDOFF.md](../HANDOFF.md) and [owner setup](OWNER_SETUP.md).

## A. Ownership and repository setup
- [x] Create a fresh private repository owned by zoeydevops without importing another project's history (19 October 2026; empty).
- [x] Use description: “A crash-recovery playground for paid AI-agent jobs over x402.”
- [ ] Configure local Git name and a verified GitHub-associated email; verify before first commit.
- [ ] Follow AGENTS.md: assistant task-branch commits/pushes; owner-authored default-branch integration, merges, and releases. Initial bootstrap commit/push remain Zoey's actions.
- [ ] Keep CODEOWNERS pointed at @zoeydevops.
- [ ] Keep external-contribution attribution and third-party license requirements accurate.
- [ ] Create labels: bug, documentation, enhancement, milestone, priority:p0, priority:p1, priority:p2, blocked, security.
- [ ] Add the selected milestone issues from docs/GITHUB_ISSUES.md.
- [ ] Use the actual MIT license included in this package.
- [ ] Fill repository About topics: x402, typescript, distributed-systems, resilience, idempotency, postgres, agentic-payments.
- [ ] Add a repository website URL only after a working static replay is published.

## B. Required application behavior
- [ ] M0 compatible SDK/queue versions and source references recorded.
- [ ] One fixed deterministic report matches the golden fixture.
- [ ] One logical order survives concurrent duplicate creation.
- [ ] A signed authorization cannot fund another order under a new key.
- [ ] The buyer never automatically generates another authorization after an ambiguous response.
- [ ] Verification does not mark payment settled.
- [ ] Unknown settlement remains unresolved; work is not prematurely admitted.
- [ ] Confirmed payment and admission outbox commit together.
- [ ] Outbox recovery tolerates repeated queue publication.
- [ ] Stale worker generations cannot publish results.
- [ ] Exactly one canonical result is stored per order.
- [ ] F1–F4 work with actual faults and observed events.
- [ ] Full service restart preserves order, result, events, and buyer journal.
- [ ] Queue recovery timing is measured and documented.
- [ ] Exhausted attempts show a paid failed job, without a fake refund.
- [ ] Result and trace reads require local authorization.

## C. Real integration evidence
- [ ] Official SDK path compiles and uses actual published SDK components.
- [ ] Only Base Sepolia exact EIP-3009 is supported.
- [ ] Asset address, decimals, facilitator, and supported pair are verified against primary metadata.
- [ ] At least one funded testnet purchase has a real transaction/receipt and expected transfer.
- [ ] The settlement-success/DB-write-failure case is reconciled from chain evidence.
- [ ] Evidence records package versions, network, confirmation depth, timestamp, and result hash.
- [ ] Simulation and real-chain traces are visibly distinguished.
- [ ] No mainnet, real-money, audited, or broad compatibility claim appears.

## D. Tests and CI
- [ ] Formatting, lint, typecheck, unit, real Postgres integration, build, and Playwright checks pass.
- [ ] Tests use checkpoints rather than arbitrary sleeps.
- [ ] Concurrent event/reconnect test proves no cursor loss.
- [ ] Redaction tests seed tokens/signatures and inspect logs, exports, and bundle output.
- [ ] Actions use minimum permissions and pinned verified commit SHAs.
- [ ] Untrusted fork PRs cannot access testnet or publication secrets.
- [ ] No pull_request_target workflow executes untrusted PR code.
- [ ] Deterministic CI requires no wallet funds, paid LLM, or faucet.
- [ ] Manual testnet checks are separately labeled, with honest skipped/blocked status.
- [ ] CI never commits generated files as a bot.
- [ ] README badges correspond to real successful workflows.

## E. Security and repository hygiene
- [ ] Review staged files and complete Git history for secrets before making the repository public.
- [ ] No .env, .local, private keys, session tokens, raw authorization payloads, or private RPC URLs are tracked.
- [ ] Ignore rules cover private traces, runtime data, test output, and node_modules.
- [ ] Public traces use the allowlist schema.
- [ ] No fake chain hash or fabricated benchmark enters documentation.
- [ ] Bind mutable lab services to loopback.
- [ ] No Docker socket, privileged container, arbitrary shell endpoint, upload, or user URL fetcher.
- [ ] Disable fault controls outside local lab mode.
- [ ] Enable GitHub private vulnerability reporting.
- [ ] Enable dependency/security alerts, reviewing any findings.
- [ ] Keep bot-authored dependency PRs out of the launch history if owner-only commits are required.
- [ ] Rotate any actual exposed secret; deleting a file from the tip alone does not remove historical exposure.

## F. Documentation and demo
- [ ] Replace planning README only after the described commands genuinely work.
- [ ] Fresh clone works with the documented Node/Docker requirements.
- [ ] Windows/PowerShell instructions use supported quoting and commands.
- [ ] Docker stop/start retains volumes; destructive reset is clearly separate.
- [ ] Explain simulation versus optional testnet configuration.
- [ ] Include architecture diagram, invariants, limitations, and test commands.
- [ ] Screenshots/video show the actual application and no secrets.
- [ ] Public replay is read-only and has no live API/payment/RPC access.
- [ ] Verify GitHub Pages repository base path and direct asset URLs.
- [ ] Keyboard navigation, contrast, reduced motion, and error states checked.
- [ ] CONTRIBUTING.md, SECURITY.md, CHANGELOG.md, issue templates, PR template, and notices are current.
- [ ] README, release, replay, video, and docs links work after publishing.

## G. Authorship verification before release
- [ ] Zoey reviews the complete diff and stages only intended files.
- [ ] Every default-branch implementation commit author is the intended verified Zoey identity; inspect committers too. Assistant task history is not merged accidentally.
- [ ] Commit messages contain no AI/provider Co-authored-by or other unwanted attribution trailers.
- [ ] No imported fork/bot commit history is merged accidentally.
- [ ] Prepare a fresh owner-authored integration squash from current main; inspect author, committer, message, and trailers. Verify any GitHub-created merge/squash metadata too.
- [ ] Distinguish commit authorship from cryptographic signing; enable verified signing only if configured and tested.
- [ ] Do not assume “I clicked Merge” changes existing commit authors.
- [ ] Confirm the default branch contributor view after GitHub finishes processing the release history.

## H. Manual release by Zoey
- [ ] Review main branch CI and the release diff.
- [ ] Update CHANGELOG with implemented behavior and actual limitations.
- [ ] Create v0.1.0 tag and GitHub release manually.
- [ ] Attach only sanitized evidence and verified build artifacts if attachments are offered.
- [ ] Publish the read-only replay manually or through an owner-triggered deployment workflow.
- [ ] Test the repository as a signed-out visitor.
- [ ] Pin the repository to the GitHub profile.
- [ ] Preserve the evidence used for the demo and tag it to this release.

## Optional post-launch polish
- [ ] Add a short architecture walkthrough video.
- [ ] Add a second recorded run illustrating an unresolved payment.
- [ ] Add well-scoped “good first issue” labels after launch.
- [ ] Publish an engineering write-up with measured results.
- [ ] Add an LLM buyer only after v1 is complete.

Open source permits others to fork and contribute. Owner-only launch history applies to your original project and AI-assisted drafts; future accepted human contributions need accurate authorship.

