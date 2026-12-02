# 11 — GitHub launch checklist

**Repository:** [ZoeyDevOps/fulfill402](https://github.com/ZoeyDevOps/fulfill402), created empty and private during bootstrap.
**Target first release:** v0.1.0, simulation-only ([ADR-070](M7_DECISIONS.md)).
**Current status:** M0–M7 merged at `cd5a15f` (PR #13) and the release record at `1ad90e6` (PR #14); v0.1.0 is the first release; the repository is private until the owner publishes it.
v0.1.0 is simulation-only: every payment in this repository comes from the simulated adapter, no funded Base Sepolia purchase has been made, and no verified-testnet, mainnet, audited or broad-compatibility claim is made (ADR-070).

## A. Ownership and repository setup

- [x] Create a fresh private repository owned by zoeydevops without importing another project's history (19 October 2026; empty). — `docs/evidence/bootstrap.md` (`gh repo create zoeydevops/fulfill402 --private`; inspected as private and empty)
- [x] Use description: “A crash-recovery playground for paid AI-agent jobs over x402.” — `docs/evidence/bootstrap.md` (`--description` at creation); `README.md` line 3 carries the same text
- [x] Configure local Git name and a verified GitHub-associated email; verify before first commit. — `docs/evidence/m7/authorship-and-tree-audit.md`
- [x] Follow the owner integration process in [docs/12](12_AUTHORSHIP_AND_GIT.md): task-branch commits/pushes; owner-authored default-branch integration, merges, and releases. Initial bootstrap commit/push remain Zoey's actions. — `docs/evidence/m7/authorship-and-tree-audit.md`; `docs/12_AUTHORSHIP_AND_GIT.md`
- [x] Keep CODEOWNERS pointed at @zoeydevops. — `.github/CODEOWNERS` (`* @zoeydevops`)
- [x] Keep external-contribution attribution and third-party license requirements accurate. — `THIRD_PARTY_NOTICES.md` (M7 inventory)
- [ ] Create labels: bug, documentation, enhancement, milestone, priority:p0, priority:p1, priority:p2, blocked, security. — **Open:** labels live in the repository settings and no label set is recorded in the tree. Owner: Zoey.
- [ ] Add the selected milestone issues from docs/GITHUB_ISSUES.md. — **Open:** no milestone issues are created in the repository. Owner: Zoey.
- [x] Use the actual MIT license included in this package. — `LICENSE` (MIT, “Copyright (c) 2026 zoeydevops”)
- [ ] Fill repository About topics: x402, typescript, distributed-systems, resilience, idempotency, postgres, agentic-payments. — **Open:** the About topics are a repository setting and are unset. Owner: Zoey.
- [ ] Add a repository website URL only after a working static replay is published. — **Open:** no website URL is set; it is added after the replay is published. Owner: Zoey.

## B. Required application behavior

- [x] M0 compatible SDK/queue versions and source references recorded. — `M0_STATUS.md`; `docs/evidence/compatibility.md` (simulated payments)
- [x] One fixed deterministic report matches the golden fixture. — `M1_STATUS.md` (simulated payments)
- [x] One logical order survives concurrent duplicate creation. — `M2_STATUS.md` (simulated payments)
- [x] A signed authorization cannot fund another order under a new key. — `M2_STATUS.md` (simulated payments)
- [x] The buyer never automatically generates another authorization after an ambiguous response. — `M2_STATUS.md` (simulated payments)
- [x] Verification does not mark payment settled. — `M2_STATUS.md`; `docs/M2_DECISIONS.md` (ADR-034) (simulated payments)
- [x] Unknown settlement remains unresolved; work is not prematurely admitted. — `M2_STATUS.md`; `M3_STATUS.md` (T18) (simulated payments)
- [x] Confirmed payment and admission outbox commit together. — `M2_STATUS.md`; `M3_STATUS.md` (simulated payments)
- [x] Outbox recovery tolerates repeated queue publication. — `docs/M3_DECISIONS.md` (ADR-042); `M3_STATUS.md` (simulated payments)
- [x] Stale worker generations cannot publish results. — `docs/M3_DECISIONS.md` (ADR-044); `M3_STATUS.md` (simulated payments)
- [x] Exactly one canonical result is stored per order. — `M1_STATUS.md`; `M3_STATUS.md` (simulated payments)
- [x] F1–F4 work with actual faults and observed events. — `M4_STATUS.md`; `M6_STATUS.md` item 1 (simulated payments)
- [x] Full service restart preserves order, result, events, and buyer journal. — `M4_STATUS.md` item 7; `docs/M4_DECISIONS.md` (ADR-054) (simulated payments)
- [x] Queue recovery timing is measured and documented. — `M4_STATUS.md` items 6–7; `docs/M4_DECISIONS.md` (ADR-054) (simulated payments)
- [x] Exhausted attempts show a paid failed job, without a fake refund. — `docs/M3_DECISIONS.md` (ADR-045); `M3_STATUS.md` (simulated payments)
- [x] Result and trace reads require local authorization. — `M3_STATUS.md` (result reads); `docs/M6_DECISIONS.md` (ADR-066) (simulated payments)

## C. Real integration evidence

v0.1.0 is simulation-only: every payment in this repository comes from the simulated adapter, no funded Base Sepolia purchase has been made, and no verified-testnet, mainnet, audited or broad-compatibility claim is made (ADR-070).

- [ ] Official SDK path compiles and uses actual published SDK components. — **Open:** blocked by ADR-070; no funded Base Sepolia slice is authorized. Owner: Zoey.
- [ ] Only Base Sepolia exact EIP-3009 is supported. — **Open:** blocked by ADR-070; no funded Base Sepolia slice is authorized. Owner: Zoey.
- [ ] Asset address, decimals, facilitator, and supported pair are verified against primary metadata. — **Open:** blocked by ADR-070; no funded Base Sepolia slice is authorized. Owner: Zoey.
- [ ] At least one funded testnet purchase has a real transaction/receipt and expected transfer. — **Open:** blocked by ADR-070; no funded Base Sepolia slice is authorized. Owner: Zoey.
- [ ] The settlement-success/DB-write-failure case is reconciled from chain evidence. — **Open:** blocked by ADR-070; no funded Base Sepolia slice is authorized. Owner: Zoey.
- [ ] Evidence records package versions, network, confirmation depth, timestamp, and result hash. — **Open:** blocked by ADR-070; no funded Base Sepolia slice is authorized. Owner: Zoey.
- [ ] Simulation and real-chain traces are visibly distinguished. — **Open:** blocked by ADR-070; no funded Base Sepolia slice is authorized. Owner: Zoey.
- [x] No mainnet, real-money, audited, or broad compatibility claim appears. — **Met at this commit, independently of funding.** `git grep -niE 'mainnet|real[- ]money|audited|broad[- ]compat' -- '*.md'` returns 30 tracked lines at `2dda735` (31 at `5c7f323`; removing a mention in #17 took it to 30); every one is either a disclaimer or a refusal path. The two the disclaimer filter leaves are `README.md:25` (the opening of the "not claimed" list) and `docs/05_API_AND_EVENTS.md:76` (the `unsupported_profile` startup refusal). Re-check after any testnet slice, which is when such a claim could first become true.

## D. Tests and CI

- [x] Formatting, lint, typecheck, unit, real Postgres integration, build, and Playwright checks pass. — **Met for the changed files, by design.** prettier 3.6.2 and eslint 9.39.1 + typescript-eslint 8.48.1 are pinned in the root `devDependencies`; `pnpm run format:check` and `pnpm run lint` pass on this branch and run in CI. They are a ratchet over the files a branch changes, because 239 files predate any formatting rule and reformatting them here would bury the release; that debt is recorded in `docs/CI_AND_RELEASE.md` as its own follow-up. typecheck (11 projects), unit (295 passed), integration (121 passed on PostgreSQL 17), build and Playwright (4 e2e, 3 replay) all ran at `9620c63` — `docs/evidence/m7/readme-sequence-9620c63.md`.
- [x] Tests use checkpoints rather than arbitrary sleeps. — `docs/M4_DECISIONS.md` (ADR-051); `M4_STATUS.md`
- [x] Concurrent event/reconnect test proves no cursor loss. — `M5_STATUS.md`
- [x] Redaction tests seed tokens/signatures and inspect logs, exports, and bundle output. — `M6_STATUS.md` item 3
- [x] Actions use minimum permissions and pinned verified commit SHAs. — `.github/workflows/ci.yml` (`contents: read`; two actions pinned to SHAs read from the GitHub API); `docs/CI_AND_RELEASE.md`
- [x] Untrusted fork PRs cannot access testnet or publication secrets. — `.github/workflows/ci.yml` uses no secret and runs on `pull_request`, which gives fork PRs a read-only token; `docs/CI_AND_RELEASE.md`
- [x] No pull_request_target workflow executes untrusted PR code. — `.github/workflows/ci.yml` is the only workflow; its triggers are `pull_request` and `push` to `main`
- [x] Deterministic CI requires no wallet funds, paid LLM, or faucet. — `.github/workflows/ci.yml` (simulated payments only; no secret; a PostgreSQL service inside the job)
- [ ] Manual testnet checks are separately labeled, with honest skipped/blocked status. — **Open:** blocked by ADR-070; no testnet workflow. Owner: Zoey.
- [x] CI never commits generated files as a bot. — `.github/workflows/ci.yml` (`contents: read`, `persist-credentials: false`, no commit, push or upload step)
- [x] README badges correspond to real successful workflows. — `README.md` advertises no badge

## E. Security and repository hygiene

- [x] Review staged files and complete Git history for secrets before making the repository public. — `docs/evidence/m7/authorship-and-tree-audit.md`
- [x] No .env, .local, private keys, session tokens, raw authorization payloads, or private RPC URLs are tracked. — `docs/evidence/m7/authorship-and-tree-audit.md`
- [x] Ignore rules cover private traces, runtime data, test output, and node_modules. — `.gitignore`; `docs/evidence/m7/authorship-and-tree-audit.md` (B4)
- [x] Public traces use the allowlist schema. — `docs/M6_DECISIONS.md` (ADR-066)
- [x] No fake chain hash or fabricated benchmark enters documentation. — **Audited at `c02d96c`:** a read-only pass over 36 evidence JSON files found 11 revision claims keyed `revision`, `commit` or `commit_sha` (Markdown evidence, and JSON fields with other names, are outside that count), every one resolving to a real commit, and one (`0b24d7c`, the independent Linux review) sitting on a task branch rather than `main`, which is where it was performed. The audit states plainly what it cannot establish — that a recorded digest was produced by the artifact it names, and that a timing was measured rather than estimated. `docs/evidence/m7/fabricated-evidence-audit.md`. Superseded: **Open:** not audited in Wave 1.
- [x] Bind mutable lab services to loopback. — `compose.yaml` (`127.0.0.1:${F402_HOST_PORT:-3402}:3000`); `docs/M4_DECISIONS.md` (ADR-052)
- [x] No Docker socket, privileged container, arbitrary shell endpoint, upload, or user URL fetcher. — `compose.yaml`; `docs/evidence/m7/authorship-and-tree-audit.md` (B5)
- [x] Disable fault controls outside local lab mode. — `docs/M4_DECISIONS.md` (ADR-052): `LAB_CONTROLS_ENABLED` defaults off
- [ ] Enable GitHub private vulnerability reporting. — **Open:** it is a repository setting and is not enabled. Owner: Zoey.
- [ ] Enable dependency/security alerts, reviewing any findings. — **Open:** alerting is a repository setting; no alert review is recorded. Owner: Zoey.
- [ ] Keep bot-authored dependency PRs out of the launch history if owner-only commits are required. — **Open:** no bot-PR policy is applied to the launch history. Owner: Zoey.
- [x] Rotate any actual exposed secret; deleting a file from the tip alone does not remove historical exposure. — `docs/evidence/m7/authorship-and-tree-audit.md`

## F. Documentation and demo

- [x] Replace planning README only after the described commands genuinely work. — **Met at `9620c63`:** every documented command, in order, from an empty checkout (commands added after that revision, such as the volume reset in #19, are not part of that run): install, typecheck, test (295), build, `trace:validate`, `replay:build`, `replay:preview` (page and manifest 200), the disposable PostgreSQL, `build`, `test:integration` (121), `lab:scenarios` (4), `test:e2e` (4), `test:replay` (3), Compose `init`/`doctor`/`up --headless`/`run`/purchase/`down`. `docs/evidence/m7/readme-sequence-9620c63.md`. Superseded: **Partially verified at `cef5b5e`:**
- [x] Fresh clone works with the documented Node/Docker requirements. — **Met.** Every documented command ran in the README's order from an empty checkout at `9620c63`, each exiting 0: install, typecheck (11 projects), test (295 passed, 7 platform skips), build, `trace:validate`, `replay:build`; then the disposable PostgreSQL, `build`, `test:integration` (121 passed, 20 files), `lab:scenarios` (4), `test:e2e` (4) and `test:replay` (3); then Compose `lab:init`, `lab:doctor` (9 checks), `lab:up --headless`, `lab:run`, a purchase admitted with payment SETTLED, and `lab:down`. Limits on the record: warm package store, partly cached image layers, no cold machine, Chromium on Windows only, no publication. `docs/evidence/m7/readme-sequence-9620c63.md`; the earlier failure that produced the build prerequisite is in `fresh-clone-cef5b5e.md`.
- [x] Windows/PowerShell instructions use supported quoting and commands. — **Executed at `cef5b5e`:** the README PostgreSQL recipe ran unchanged in Git Bash (exit 0); its PowerShell `F402_TEST_ADMIN_URL` assignment connected the suites to PostgreSQL 17.11 without echoing the password. Canonical lab commands and e2e ran in fresh PowerShell sessions. The first integration failure was missing host build assets, not quoting. `docs/evidence/m7/fresh-clone-cef5b5e.md`.
- [x] Docker stop/start retains volumes; destructive reset is clearly separate. — `M1_STATUS.md`; `M2_STATUS.md`; `scripts/lab/down.ts`
- [x] Explain simulation versus optional testnet configuration. — `README.md`; `docs/M7_DECISIONS.md`
- [x] Include architecture diagram, invariants, limitations, and test commands. — `README.md`: it links docs/02 (Mermaid diagrams), docs/03 and docs/04, and has the sections “What it does not claim” and “Running it”
- [x] Screenshots/video show the actual application and no secrets. — `docs/evidence/m5/`; `docs/evidence/m6/a1415a2/walkthrough/`; `docs/evidence/m7/authorship-and-tree-audit.md` (C6–C10)
- [x] Public replay is read-only and has no live API/payment/RPC access. — `M6_STATUS.md` item 5
- [ ] Verify GitHub Pages repository base path and direct asset URLs. — **Open:** the replay is not published. The relative base is proved only under a local `/fulfill402/` path (`M6_STATUS.md` items 4–5). Owner: Zoey.
- [x] Keyboard navigation, contrast, reduced motion, and error states checked. — **Checked with tooling, assistive technology still not run.** axe (`@axe-core/playwright` 4.11.0) runs against WCAG 2.1 A/AA in two places: the published replay (two states plus a control that injects an image without `alt` and requires the same scan to report `image-alt`) and the authenticated operator dashboard inside the existing e2e flow. It found a real defect — `aria-label` on a role-less `div` for the scenario moments, which only rendered after navigation — now fixed with `role="group"`. Keyboard operation of the player and scrubber is tested separately because axe cannot. Contrast, labels, error states and automation-level checks are covered; a screen-reader pass and real assistive-technology testing were **not** run, and that remains open for a human. `apps/web/test/replay/accessibility.spec.ts`, `apps/web/test/e2e/dashboard.spec.ts`. Superseded: **Open:** assistive technology not run.
- [x] CONTRIBUTING.md, SECURITY.md, CHANGELOG.md, issue templates, PR template, and notices are current. — **Met at this commit:** CONTRIBUTING.md now lists the commands that exist and the implemented milestones; SECURITY.md matches the real surface (health `GET`/`HEAD`, Origin required on mutations and optional on the read-only controls route); CHANGELOG.md names the merged milestones and the CI workflow, which has run green on the `main` pushes at `c3fcf05` (run `46725579602`) and `2dda735` (run `46876539971`), 23 of 23 steps each; `THIRD_PARTY_NOTICES.md` covers the shipped dependencies. The issue templates and PR template were read against the code: the PR template's checklist matches ADR-070 and the owner integration process in [docs/12](12_AUTHORSHIP_AND_GIT.md), and the bug template's payment-mode list now marks the testnet option as not implemented in v0.1.0. Previously open: CONTRIBUTING.md and the templates were not reviewed. Owner: assistant.
- [ ] README, release, replay, video, and docs links work after publishing. — **Open:** the repository is unpublished, so the post-publication links are untested; check them after publication. Owner: Zoey.

## G. Authorship verification before release

- [ ] Zoey reviews the complete diff and stages only intended files. — **Open:** the owner review and staging have not happened. Owner: Zoey.
- [x] Every default-branch implementation commit author is the intended verified Zoey identity; inspect committers too. Task-branch history is not merged accidentally. — **Met at `1ad90e6`.** `git log --format='%cn <%ce>' 1ad90e6 | sort | uniq -c` gives 77 `ZoeyDevOps <299224361+ZoeyDevOps@users.noreply.github.com>` and 14 `GitHub <noreply@github.com>` (the web-created merge commits), and all 91 commits are authored by ZoeyDevOps. The five stale branches and the merged `integration/m0-compatibility` were deleted on 18 November 2026; on 1 December 2026 the remote had `main`, the candidate branch and `fix/public-authorship` (three owner-authored commits from the closed PR #15), and no non-owner-authored commit is an ancestor of `main` (audit A8). GitHub can still serve an unreferenced commit by its exact id until it garbage-collects it.
- [x] Commit messages contain no AI/provider Co-authored-by or other unwanted attribution trailers. — `docs/evidence/m7/authorship-and-tree-audit.md`
- [x] No imported fork/bot commit history is merged accidentally. — `docs/evidence/m7/authorship-and-tree-audit.md`
- [ ] Prepare a fresh owner-authored integration squash from current main; inspect author, committer, message, and trailers. Verify any GitHub-created merge/squash metadata too. — **Open:** the owner-authored integration squash does not exist yet. Owner: Zoey.
- [ ] Distinguish commit authorship from cryptographic signing; enable verified signing only if configured and tested. — **Open:** no signing configuration exists. Owner: Zoey.
- [ ] Do not assume “I clicked Merge” changes existing commit authors. — **Open:** the owner applies this rule at merge time. Owner: Zoey.
- [ ] Confirm the default branch contributor view after GitHub finishes processing the release history. — **Open:** the contributor view can be checked only after publication. Owner: Zoey.

## H. Manual release by Zoey

- [ ] Review main branch CI and the release diff. — **Open:** the main-branch run for the release-record merge `1ad90e6` is `46381496937`, and the release candidate is the diff to review. Owner: Zoey.
- [ ] Update CHANGELOG with implemented behavior and actual limitations. — **Open:** the `0.1.0` section is marked unreleased; the owner dates it and confirms it at the tag. Owner: Zoey.
- [x] Merge the deletion-only slice: the agent-instruction files and their inbound links. — **Met:** merged as PR #17 (`c3fcf05`).
- [ ] Create v0.1.0 tag and GitHub release manually. — **Open:** no tag and no release exist. Owner: Zoey.
- [ ] Attach only sanitized evidence and verified build artifacts if attachments are offered. — **Open:** no artifacts are attached. Owner: Zoey.
- [ ] Publish the read-only replay manually or through an owner-triggered deployment workflow. — **Open:** the replay is built locally and is not published. Owner: Zoey.
- [ ] Test the repository as a signed-out visitor. — **Open:** this needs the published repository. Owner: Zoey.
- [ ] Pin the repository to the GitHub profile. — **Open:** a profile action after publication. Owner: Zoey.
- [ ] Preserve the evidence used for the demo and tag it to this release. — **Open:** the evidence is not yet tied to a tag. Owner: Zoey.

## Owner actions before publication

Only the owner can take these steps; an assistant takes none of them. The open items above marked `Owner: assistant` are separate.

- The stale branches (`task/m1-foundation`, `task/m2-purchase`, `task/m3-durable-execution`, `claude/dreamy-fermat-fedv65`, `agent/fulfill402-m6-handoff`, `integration/m0-compatibility`) are **deleted** (18 November 2026). They carried 12 non-owner-authored commits outside `main`; GitHub can still serve an unreferenced commit by its exact id until it garbage-collects it, and branch deletion is not a history rewrite.
- Set the repository labels and the milestone issues; set the About topics, the About text, and the website URL after the replay is published.
- Enable private vulnerability reporting, the dependency and security alerts, and the branch rules that protect the default branch.
- Merged as PR #13 (`cd5a15f`) after four green pull-request runs (`43497379955`, `43498379718`, `43907872272`, `43911159208`); the first `main` run `44314670066` also finished success.
- The deletion-only slice is merged (PR #17, `c3fcf05`); next, tag `v0.1.0`, publish the release and the replay, and test the repository as a signed-out visitor.

## Optional post-launch polish

- [ ] Add a short architecture walkthrough video.
- [ ] Add a second recorded run illustrating an unresolved payment.
- [ ] Add well-scoped “good first issue” labels after launch.
- [ ] Publish an engineering write-up with measured results.
- [ ] Add an LLM buyer only after v1 is complete.

Open source permits others to fork and contribute. Owner-only launch history applies to your original project and AI-assisted drafts; future accepted human contributions need accurate authorship.
