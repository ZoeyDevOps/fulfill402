# CI and release specification

No active workflow is shipped in the planning-only package because the runtime scripts do not exist yet. Add real workflows at M7; do not add an always-green placeholder.

## PR workflow
Trigger on pull_request and pushes to the owner-selected main branch. Use permissions: contents: read. Pin verified full commit SHAs for third-party actions after checking the actual upstream release.

Jobs:
1. Validate install using Node 24, pinned pnpm, frozen lockfile.
2. Run format/lint/typecheck and unit tests.
3. Start isolated Postgres and run migration/integration/scenario checks.
4. Build API, worker, buyer, and frontend.
5. Run Playwright smoke against the actual local lab and static replay.
6. Run a reviewed secret scan, including committed replay assets.

Cache only appropriate dependency artifacts. Use isolated per-job databases and a cleanup trap. Set job timeouts. Upload redacted failure evidence only.

Never use pull_request_target to execute incoming code with secrets. Never expose a funded wallet or private RPC secret to fork PRs. Tests should use simulated payments unless the explicit manual testnet workflow is selected.

## Testnet workflow
Manual owner-triggered run only, with a clear environment gate and small spending limits. Record blocked/skipped tests honestly. Keep secret-containing logs and raw signed payloads out of uploaded artifacts. It should not publish a release.

A funded testnet run can also be performed locally; keep sanitized evidence attached to the implementation revision.

## Static replay deployment
Separate build from live server. Publish only replay assets generated from reviewed sanitized traces. GitHub Pages may require contents: read, pages: write, and id-token: write for the deploy job; grant these only to the trusted owner-triggered deployment path, not PR checks.

Configure the repository base path. Verify published asset URLs and signed-out access. Ensure no live API URL or runtime credentials are bundled.

## Release
Zoey manually reviews main CI, author/trailer history, notices, changelog, and release gates; then tags v0.1.0 and creates the release.

CI must not commit generated docs, dependencies, version bumps, contributor lists, or traces. Assigned assistant task-branch commits are permitted under AGENTS.md; owner integration controls default-branch authorship. A workflow run is not the same as a source-code contribution, but workflows must still avoid writing unexpected commits.

## Evidence to retain
Compatibility version table; deterministic check results; funded receipt summary; F1–F4 safe traces; report hash; fresh-clone record; actual measured recovery duration; screenshot/video source run; release checklist status.

