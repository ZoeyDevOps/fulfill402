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

## Interaction rules
Before a valid run, fault controls explain what must happen first. A control arms a specific checkpoint, not a race against an animation. F4 is enabled after a worker child exits or another eligible recovery condition exists.

Keep request failure separate from payment failure. Example: “Response lost; checking existing order.” An unresolved payment is not a green failure state.

Timeline filters are optional polish. Raw event inspection and reconnect behavior are required.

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
5. Start the deterministic sample purchase.
6. Trigger F1–F4 in their documented order.
7. Download the report and sanitized trace.
8. Stop and restart services using the same volumes.
9. Recover the same order.
10. Optionally follow the separate Base Sepolia guide.

Runtime commands are defined in TOOLKIT.md and must not be advertised as implemented until their milestone passes.

