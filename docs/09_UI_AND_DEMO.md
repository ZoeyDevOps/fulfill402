# 09 — UI contract and demonstration

## Screen
A calm, technically readable single page. Light or dark neutral palette, restrained accent colors. No animated currency rain or claims of “autonomous AGI.”

Top bar: Fulfill402, local/live vs recorded label, simulation vs Base Sepolia label, run ID, connection status.

Main area:
- Buyer card: intent key suffix, current action, authorization count.
- Payment card: quoted atomic amount, mode, submitted/confirmed/unresolved state.
- Order card: order ID, immutable input hash, admission/execution state.
- Worker card: process alive/exited, generation, attempt count, checkpoint.
- Four scenario controls with plain-language explanations.
- A vertical event timeline with event type, source, time, and inspectable safe payload.
- Result pane: report preview, exact SHA-256, and download.
- Evidence summary: logical orders, authorizations created, credited settlements, attempts, published results.

Counters are derived from committed state/events. Show unknown values as unknown, not zero. Never display a simulated receipt as a blockchain transaction.

## Buyer instruction lifecycle

An operator instruction is a committed command, not a message. It stays PENDING until the purchase it asked for
reaches a terminal state (SETTLED or REJECTED); a failed or pending attempt leaves it in place, so the follower
retries and a restarted follower resumes. A terminal purchase consumes exactly the instruction the buyer names
on its own request, so an armed F2 instruction is never eaten by an ordinary purchase. Intent creation never
consumes it: an outage between the unpaid order and the payment would otherwise erase the instruction with the
order still open and re-arming refused as `order_exists`.

## Interaction rules
Before a valid run, fault controls explain what must happen first. A control arms a specific checkpoint, not a race against an animation. F4 is enabled after a worker child exits or another eligible recovery condition exists.

Keep request failure separate from payment failure. Example: “Response lost; checking existing order.” An unresolved payment is not a green failure state.

Timeline filters are optional polish. Raw event inspection and reconnect behavior are required.

## State matrix (M5; the source of truth for `apps/web/src/view.ts` and the Playwright assertions)
Every card reads `GET /api/dashboard` (operator only): one REPEATABLE READ snapshot of committed rows. The page re-reads it whenever the stream delivers an event and every 2 s; nothing is predicted, animated or counted locally. Each status is written as text; the colour bar beside it (green ok, blue in progress, amber attention, red bad, dashed grey unknown) never carries meaning alone.

**Page states.** *Loading*: every card value reads `unknown`. *Signed out* (401): the sign-in form is shown; every value reads `unknown`. *API unreadable*: an alert says the committed state could not be read; every value reads `unknown`. *Recorded* (`?mode=recorded`): the page reads only `./trace.json`, makes no `/api` request, shows “Recorded run — read only”, and every card value reads `unknown` (the trace carries events, not a snapshot). *Loaded, no run*: “No run yet”.

| Card | Row | Shown (by committed state) |
| --- | --- | --- |
| Buyer | Intent key | `…` + last 4 characters of the idempotency key; “no intent yet” |
| Buyer | Current action | No order: “No purchase intent yet”. F1, only as far as the API observed it, while there is no result: its barrier holds the paid response → “Paid; the API is holding the response at after_admission_commit_before_http_response (not sent yet)”; released but no drop recorded yet → “Held response released; the API has not recorded the drop yet”; the API recorded the drop → “Response lost: the API dropped it after admission committed; the order and payment stand” (all amber; a request failure, never a payment state). The buyer's own “Response lost; checking existing order.” is its CLI output, which the API does not observe, so the page does not claim it. No payment: “Intent created; awaiting payment” — intent creation answers 201 and issues no challenge, so naming a 402 here would invent state. PREPARED/SUBMITTING: “Authorization submitted; waiting for settlement”. UNRESOLVED: “Payment outcome not established; reading the same order, no new authorization” (amber). REJECTED: “Payment rejected; the buyer stops”. SETTLED without result: “Paid; waiting for the report”. Result: “Result available to download” |
| Buyer | Authorizations created (buyer journal) | Always “unknown — the buyer's journal is not reported to the API” (no buyer telemetry route exists yet) |
| Buyer | Authorizations bound by the API | Count of payment bindings in the run |
| Payment | Mode | Simulated: “Simulated payment — not a blockchain transaction”; Base Sepolia: “Base Sepolia testnet” |
| Payment | Quoted amount | `<amount> atomic units (<network>)`; “not quoted yet” |
| Payment | Payment state | None: “Not submitted”. SETTLED: “Settled (simulated settlement)” or “Confirmed on Base Sepolia” (green). UNRESOLVED: “Unresolved — outcome not established yet; reconciling” (amber, **never green**). REJECTED: “Rejected (code)” (red). Otherwise “Submitted; awaiting settlement” |
| Payment | Receipt | `sim_…<6>` + “— simulated receipt ID, not a transaction hash”; “none recorded”. No transaction hash is shown in M5 |
| Order | Order ID, Input hash, Current generation | As stored; “no order yet” |
| Order | Admission and execution | AWAITING_PAYMENT “Awaiting payment”; PAYMENT_PENDING “Payment submitted; not admitted yet”; PAYMENT_UNRESOLVED “Payment unresolved; not admitted” (amber); PAYMENT_REJECTED, EXPIRED (red); QUEUED “Admitted; queued for a worker”; RUNNING “Admitted; a worker attempt is running”; RETRYING (amber); COMPLETED “Completed; result published” (green); FAILED “Failed; attempts exhausted, payment stays settled” (red) |
| Worker | Worker child | The supervisor's latest committed observation in this run (there is no live process probe): none → “unknown — no supervisor observation in this run”; barrier parked → “Parked at <checkpoint> (generation g); no exit recorded”; kill claimed → “Kill claimed at <checkpoint>; waiting for the observed exit”; `worker.process_exited` → “Exited: child #n, signal S \| exit code c, at <checkpoint> (generation g), observed <time>” (red); restart applied → “New child #n started by the restart control; no exit recorded since”; barrier released → “Released from <checkpoint> (by); no exit recorded” |
| Worker | Latest attempt, Attempts | “generation g: STATE at checkpoint”; count of attempts in the run |
| Result pane | Status | Result row: “Published (one canonical result for this order)”, SHA-256, bytes, generation, time, a preview read through the authenticated result route, and a download link. Otherwise “Not published yet”, “No result: execution failed”, “no order yet” or `unknown` |
| Evidence counters | Logical orders, Authorizations bound, Credited settlements (SETTLED payments), Worker attempts, Published results | Counts in the run from the snapshot; “unknown” when no snapshot. **Authorizations created** is always “unknown — not reported to the API”. A derived count of zero is shown as 0; an underived one never is |

**Controls.** Each button keeps its explanation visible and a reason line (`Disabled: <reason>` or `Available now.`) linked by `aria-describedby`. The first matching row wins. The API still decides every control and records every refusal; this gating is a courtesy.

| Precondition, in order | Disabled reason (all four) |
| --- | --- |
| Recorded mode | “Recorded run — read only. Controls cannot affect live infrastructure.” |
| Signed out | “Sign in as the local operator first.” |
| No snapshot | “Waiting for the API's committed state.” |
| Controls off | “Lab controls are off in this runtime (LAB_CONTROLS_ENABLED is not set).” |
| No run | “Start a run first: no run exists.” |
| Run not ACTIVE | “This run is <state>; controls need an active run.” |
| Request in flight (that control) | “Sending to the API…” |

| Control | Enabled when | Otherwise |
| --- | --- | --- |
| Start the sample purchase (BUY) | No PENDING `purchase` and no order in the run; the API refuses otherwise (`control_already_armed`, `order_exists`) | “Instructed: waiting for the local buyer (buyer follow) to request the order.” / “This run already has its order; the buyer recovers it on its own, and a pending instruction survives a restart. Nothing to instruct.” / with the order's result published: “This run already has its order and its result; nothing left to recover.” |
| F1 drop response | No PENDING `drop_response` and the API barrier was never reached in this run | “Armed: the next paid purchase's response will be dropped after admission commits.” / “Already used in this run: one response drop per run.” |
| F2 duplicate purchase | No PENDING `duplicate_purchase` | “Armed: the local buyer will send its one journaled authorization twice at the same time; both requests carry the same authorization.” The buyer follows the instruction itself; it is consumed only when the purchase it asked for reaches a terminal state. |
| F3 kill worker (arms `worker_after_claim`) | No PENDING `crash_worker`, no unreleased worker barrier, and the latest observation is not an exit or a claimed kill | “Armed: waiting for a worker child to park at worker_after_claim.” / “A worker child is parked at <name>; wait for its release or kill.” / “The worker child has exited; restart it with F4 first.” |
| F4 restart and recover | The latest observation is a recorded `worker.process_exited` and no `restart_recover` is PENDING | “Restart requested; waiting for the supervisor.” / “Needs an exited worker child: arm F3 and let the supervisor record the child's exit first.” |

**Connection line** (`role="status"`, `aria-live="polite"`): “Connecting to the event stream…”, “Connected; no events yet”, “Connected; last event N”, “Reconnecting from event N (attempt k)”, “Stream failed: operator sign-in required”, “Stream failed: run not found”, “Stream failed: gave up reconnecting” (after 30 attempts), “Recorded run — read only (N events)”, or “No event stream: no run to follow”. The stream follows the last run a snapshot reported: a failed or signed-out snapshot read neither stops nor resets it, and any restart of the stream for the same run resumes after the last event the page holds (`Last-Event-ID`), never from 0.

**Timeline and inspector.** Events are kept once per seq, in seq order. Each row is a button (number, type, source, time); the inspector shows event id (seq), type, source, timestamp, entity, correlation, payment mode and the safe payload exactly as the server projected it, plus how many fields the server withheld.

**Accessibility.** DOM order is the reading order (top bar, capability notice, sign-in, cards, controls, timeline, inspector, result, counters); the layout never reorders it. Focus is visible on every control. `prefers-reduced-motion: reduce` removes every transition and animation (the page defines none to begin with). The layout works at 1280×800 and at 390 px wide without horizontal scrolling.

## Static replay
Use exactly the same event renderer with a replay data source. It accepts the versioned exported trace, can play/pause/scrub recorded events, and always shows “Recorded run — read only.”

The fault controls in replay are disabled and can jump to recorded scenario moments; they never claim to affect live infrastructure. The bundle must not contain runtime credentials, a database client, live API defaults, or testnet keys.

A public static GitHub Pages deployment is a suitable target. Its content and video must be generated from actual runs. Respect repository subpath/base URL behavior and verify the deployed path after publication.

## 90–120 second video
0–15s: “This agent buys one report over x402. Fulfill402 keeps the purchase recoverable when processes fail.”
15–30s: Start the run, show intent -> 402 -> authorization -> confirmed/simulated settlement -> paid admission.
30–50s: Drop the response. Show the buyer recovering the same order without creating another authorization.
50–65s: Submit duplicate purchase; show one logical order and one credited settlement.
65–85s: Kill the worker at its checkpoint. Show actual exit and pending report.
85–105s: Restart/recover. Show newer attempt, completed report, and unchanged purchase.
105–120s: Inspect report hash and event evidence. State “Execution may retry; one result is published.”

If the video mixes simulated and testnet footage, label each segment. Do not imply one continuous real-chain run if it was assembled from separate runs.

## Fresh-clone reviewer script
1. Read the prerequisites and explicit payment-mode explanation.
2. Initialize ignored local config.
3. Start local services retaining named volumes.
4. Authenticate the loopback dashboard with the generated bootstrap code.
5. Start the local buyer once (`buyer follow --run <id>`), then start the deterministic sample purchase from the dashboard; the page instructs the buyer and never holds its credential.
6. Trigger F1–F4 in their documented order.
7. Download the report and sanitized trace.
8. Stop and restart services using the same volumes.
9. Recover the same order.
10. Optionally follow the separate Base Sepolia guide.

**Compose limitation (ADR-052).** Steps 3 and 6 cannot be combined under Compose: a port-mapped request is not a loopback peer, so every lab control answers 403 by design. Run F1–F4 as host processes with `pnpm lab:scenarios` (README, "Recovery scenarios"). Step 10 is unavailable in v0.1.0 (ADR-070).

Runtime commands are defined in TOOLKIT.md and must not be advertised as implemented until their milestone passes.

