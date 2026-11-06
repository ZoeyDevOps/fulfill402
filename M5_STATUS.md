# M5 dashboard and event timeline status (delivered, awaiting review)

M5 is implemented on task branch `agent/fulfill402-m5-1538`, based on `41dbc44` (M4 merged), code revision `5dc1c7c`. It awaits Codex review and owner integration; nothing here implies acceptance, merge or release. M6 (real evidence, static replay, fresh clone) is not started. Decisions: [ADR-056 to ADR-060](docs/M5_DECISIONS.md). Evidence: [docs/evidence/m5-ui.md](docs/evidence/m5-ui.md), [docs/evidence/m5/](docs/evidence/m5/) (five screenshots, `playwright-summary.json`) and [docs/evidence/m5-integration-5dc1c7c.md](docs/evidence/m5-integration-5dc1c7c.md).

## Delivered (the seven playbook items)
1. **Screen contract**: [docs/09](docs/09_UI_AND_DEMO.md) now has the state matrix: page states, every card row in every state including unknown, the precondition and per-control enable rules with their exact disabled reasons, connection lines, timeline/inspector and accessibility. `apps/web/src/view.ts` implements it as pure functions.
2. **Committed state**: `GET /api/dashboard` (operator) is one REPEATABLE READ snapshot with its event cursor (`packages/db/src/dashboard.ts`). Counters are derived there. *Authorizations created* is unknown, because the buyer's journal is not reported to the API. No migration (schema 3).
3. **Event stream**: `GET /api/runs/:id/events` (operator) sends SSE frames with `id` = seq, polled from the database, and resumes after `Last-Event-ID`. The client (`apps/web/src/stream.ts`) is a fetch stream that dedupes by seq and reports connected / reconnecting from N / failed in an `aria-live` status. The renderer (`Timeline.tsx`) is separate from the `TimelineSource`; `recordedSource` is M6's seam.
4. **Gated controls**: F1–F4 use the M4 routes from a lazily loaded `lab-controls` chunk (ADR-059). F4 is enabled only after a recorded `worker.process_exited`. Every disabled button states its reason; the server still decides.
5. **Inspector**: id, type, source, timestamp, entity, correlation, mode and the safe payload, all from the server's `toDisplayEvent` allowlist projection, plus how many fields it withheld.
6. **Accessibility**: DOM order is the reading order; visible focus; text for every status (colour is only a side bar); `prefers-reduced-motion` removes all transitions; checked at 1280×800 and 390×844.
7. **Playwright** (Chromium): an F3 → kill → F4 (keyboard) → published result run through the page, a real API restart and reconnect, the non-operator denial matrix, and recorded mode disabled with zero API requests.

## Validation actually run (revision `5dc1c7c`, Node 24.19.0, disposable PostgreSQL 17.11)
- `pnpm typecheck`, `pnpm build`: exit 0.
- `pnpm test`: **exit 1**, only from `scripts/lab` `doctor.test.ts` (`Node.js >=24.22.0 <25 is required`). This is an environment failure, not a pass. With `--no-bail`: 251 passed, 1 failed, 7 skipped.
- `pnpm test:integration`: exit 0; db 44, worker 8, payments 2, api 54 = 108.
- `pnpm test:e2e`: exit 0; 3 passed; the full F3 → F4 run took 18.1 s, with 15.5 s from the kill appearing on the page to the published result appearing.
- Not run: Compose / `lab:up`, Firefox/WebKit, assistive-technology output, Node 24.22, Linux, funded Base Sepolia.

## Open risks (probe these)
- **ADR-059 narrows an M4 check.** The live bundle now names the control routes, in one lazy chunk. M6's replay build must exclude that chunk; nothing enforces that yet.
- **No liveness probe.** The worker card reports the supervisor's latest committed observation, and the initial child's start is not an event (it has no run). Before any observation the card reads unknown.
- **The purchase is not driven by the page.** The buyer CLI runs it, so the dashboard never holds the buyer credential. The `purchase` lab command target exists in the schema but has no consumer.
- **Polling costs.** Each open stream polls `readEvents` every 250 ms, and the page re-reads the snapshot every 2 s and on each event. This is fine for one local operator, not for many viewers.
- **Snapshot and stream are separate reads**, so the cards and the timeline can disagree for up to about one poll interval. Each is committed state.
- **The capability notice text is still M3b's** (`CAPABILITY_NOTICE`, which `startup.test.ts` requires), and `MILESTONE` is still `M4`. Neither is changed in M5.
- F3 becomes enabled again after a recovery; a second kill in the same run is decided by the server (one per run and generation, ADR-051).
- Only Windows and Chromium were exercised. The observed kill is `SIGKILL` with exit code null (Node on Windows).
