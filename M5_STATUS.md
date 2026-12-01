# M5 dashboard and event timeline status (merged, PR #7 `3943986`)

M5 is implemented on task branch `agent/fulfill402-m5-1538`, based on `41dbc44` (M4 merged). The current code revision is `d7f9712`: the review round 1 fixes on top of `5dc1c7c`. It was merged as PR #7 (`3943986`); nothing here implies acceptance beyond that merge. M6a merged as PR #8 (`5596036`) and M6b as PR #10 (`5231a36`); only item 2 (funded Base Sepolia) remains blocked under ADR-070 — see [M6_STATUS.md](M6_STATUS.md).

- Decisions: [ADR-056 to ADR-062](docs/M5_DECISIONS.md).
- Evidence: [docs/evidence/m5-ui.md](docs/evidence/m5-ui.md), [docs/evidence/m5/](docs/evidence/m5/) (five screenshots and `playwright-summary.json`) and [docs/evidence/m5-integration-d7f9712.md](docs/evidence/m5-integration-d7f9712.md). The first delivery's record is [m5-integration-5dc1c7c.md](docs/evidence/m5-integration-5dc1c7c.md).

## Delivered (the seven playbook items)

1. **Screen contract.** [docs/09](docs/09_UI_AND_DEMO.md) holds the state matrix: page states; every card row in every state, including unknown; the precondition and per-control enable rules with their exact disabled reasons; the connection lines; the timeline and inspector; and accessibility. `apps/web/src/view.ts` implements it as pure functions.
2. **Committed state.** `GET /api/dashboard` (operator) is one REPEATABLE READ snapshot together with its event cursor (`packages/db/src/dashboard.ts`), and the counters are derived inside it. _Authorizations created_ stays unknown. No migration (schema 3).
3. **Event stream.** `GET /api/runs/:id/events` (operator) sends SSE frames with `id` = seq, reads them from the database by polling, and resumes after `Last-Event-ID`. The client stream follows its run across failed snapshot reads and never restarts from 0 for the same run. It dedupes by seq and reports connected, reconnecting from N, or failed in an `aria-live` status. The renderer is separate from the `TimelineSource`. Shutdown ends open streams.
4. **Gated controls.** _Start the sample purchase_ and F1–F4 call the lab routes from a lazily loaded `lab-controls` chunk (ADR-059). F4 is enabled only after a recorded `worker.process_exited`. Every disabled control states its reason, and the server still decides.
5. **Inspector.** It shows id, type, source, timestamp, entity, correlation, mode and the safe payload, all from the server's `toDisplayEvent` allowlist projection, plus a count of withheld fields.
6. **Accessibility.** DOM order is the reading order, focus is visible, and every status is text (colour is only a side bar). `prefers-reduced-motion` removes all transitions. The layout was checked at 1280×800 and 390×844.
7. **Playwright (Chromium).** One run driven through the page:
   - sign in, arm F3, start the purchase (the page instructs the local buyer), kill, F4 by keyboard, published result;
   - a real API outage that spans a failed snapshot read, with the reconnect asserted to carry `Last-Event-ID`;
   - the non-operator denial matrix;
   - recorded mode with every control disabled and zero API requests.

## Review round 1 (Codex, REQUEST_CHANGES on `6a77d9d`)

| Finding                                                                                                             | Fix                                                                                                                                                                                                                                                                                                                                                                                                                        | Regression                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A failed snapshot read stopped the stream; recovery restarted it from seq 0 and cleared the timeline (two findings) | The page follows the last run a snapshot reported. A failed or signed-out read no longer stops the stream. A terminally failed stream restarts from the last applied seq (`liveSource(..., { fromSeq })`). Events are cleared only when the run changes                                                                                                                                                                    | E2E: the API stays down until the page reports the failed snapshot read. The reconnect must keep “Reconnecting from event 22”, every reconnect must send `Last-Event-ID: 22`, and the timeline must be unchanged. With the old behaviour restored it fails (“No event stream: no run to follow”). Unit: a restarted source sends `fromSeq` |
| The purchase was launched outside the UI                                                                            | ADR-061: `POST /api/lab/runs/:id/commands/purchase` (operator, fixed `{}`) arms the schema's `('buyer','purchase')` command. `buyer follow --run` reads `GET /api/runs/:id/buyer-instruction` (buyer-only, lab-only, read-only) and makes the journaled purchase once per instruction. The API applies the instruction when it sees the buyer's order. The buyer has no lab route, and the page never holds its credential | E2E: the purchase is clicked on the page and the buyer logs `admitted`. Integration: instruction lifecycle, 401s, 409 `control_already_armed` / `order_exists`. Denial matrix: the new route                                                                                                                                               |
| F1 claimed “Response lost; checking existing order.” while the response was only held (two findings)                | ADR-062: `order.responseHold` is `held`, `released` or `dropped`. `dropped` requires the API's own record, written after it destroyed the socket. The page never claims the buyer's recovery                                                                                                                                                                                                                               | Integration: the real barrier holds a paid response, which reads `held` (and still `held` 300 ms later) until release and the recorded drop. Unit: the text for each state; held and released never mention loss or recovery                                                                                                               |
| An open SSE stream blocked graceful shutdown                                                                        | `createStreamRegistry`: `main.ts` ends every open stream before `close(server)`; a stream requested while closing is 503                                                                                                                                                                                                                                                                                                   | Integration: an open stream is ended, `server.close()` completes within 3 s, and a new stream is refused with 503                                                                                                                                                                                                                          |

The nonblocking notes are left for a later round: the retry budget resets on every 200, so repeated empty 200s never reach “gave up”. The kill-to-result timer now starts after the exit is visible, because the purchase step it followed was replaced.

## Validation actually run (revision `d7f9712`, Node 24.19.0, disposable PostgreSQL 17.11)

- `pnpm typecheck` and `pnpm build`: exit 0.
- `pnpm test`: **exit 1**, only from `scripts/lab` `doctor.test.ts` (`Node.js >=24.22.0 <25 is required`). This is an environment failure, not a pass. With `--no-bail`: 252 passed, 1 failed, 7 skipped.
- `pnpm test:integration`: exit 0; db 44, worker 8, payments 2, api 57 = 111.
- `pnpm test:e2e`: exit 0; 3 passed. The full run took 20.0 s, and the published result appeared 14.9 s after the kill became visible.
- Not run: Compose / `lab:up`, Firefox/WebKit, assistive-technology output, Node 24.22, Linux, funded Base Sepolia.

## Open risks (probe these)

- **ADR-059 narrows an M4 check.** The live bundle now names the control routes in one lazy chunk. The M6 replay build must exclude that chunk; nothing enforces it yet.
- **The buyer instruction channel.** It is a buyer-readable route outside `/api/lab`; it exposes only a command id and has no side effect. It is applied by the buyer's next order or payment request in the run. If the API crashes between creating the order and applying the instruction, the instruction stays PENDING until the buyer's payment request applies it. The follower remembers handled ids in memory only, and a restarted follower re-runs the journaled purchase, which recovers the same order without a new authorization.
- **No liveness probe.** The worker card reports the supervisor's latest committed observation. Before any observation it reads unknown.
- **Polling.** Each open stream polls `readEvents` every 250 ms, and the page re-reads the snapshot every 2 s and on each event. This suits one local operator, not many viewers. The cards and the timeline can disagree for up to about one poll interval.
- **Stale strings, fixed in the release candidate.** At this milestone the capability notice named M3b and `MILESTONE` read `M4`; the release candidate corrects both and pins the notice text.
- **F3 after recovery.** F3 is enabled again after a recovery; a second kill in the same run is decided by the server (ADR-051).
- **Coverage.** Only Windows and Chromium were exercised. The observed kill is `SIGKILL` with exit code null (Node on Windows).

## Conductor review, round 2 (2026-11-06)

Five blocking entries across the two reviewers; four unique findings, all closed in `c945e04`:

1. F2 now reaches the buyer, so the UI-triggered scenario actually submits the one authorization twice.
2. The instruction survives intent creation, is retried after a failure, resumes after a restart, and is
   consumed only by a terminal purchase that names it.
3. A client that disconnects during the run lookup no longer leaves a registered stream polling.
4. The buyer card no longer claims a 402 that intent creation does not issue.

Checks at `c945e04`: typecheck, build, 114 integration tests and 4 Playwright tests, all green on this host.
Each fix has a red-green proof: `docs/evidence/m5-integration-c945e04.md`.
