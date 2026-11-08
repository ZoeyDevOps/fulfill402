# M6 decisions

Slice M6a (items 1, 3 and 7 of M6). Numbering continues from the M5 records.

## ADR-066 — The trace export shares the dashboard's allowlist and refuses like an unknown run

**Context.** docs/05 named `GET /api/runs/:id/export` and the `fulfill402.trace.v1` envelope but no implementation, validator or refusal rule existed. The M5 display projection (`toDisplayEvent`) already filtered event data for the live timeline, and the static replay (M6 item 4) must use the same renderer.

**Decision.**
- One allowlist, `EVENT_DATA_ALLOWLIST` in `packages/contracts/src/trace.ts`, and one projection, `projectEventData`, are used by both the live stream (`toDisplayEvent`; `DISPLAYABLE_EVENT_KEYS` is now the same array) and the export (`buildTrace`). A key reaches either surface only when listed. A value must be `null`, a boolean, a safe integer or a *plain token* (`[A-Za-z0-9_.:+-]{0,160}`), and what survives passes the payload tripwire again or the whole payload is withheld. The plain-token rule is new and also tightens the dashboard: a path, URL, header value, cookie pair or sentence under an allowlisted key is withheld and counted in `omittedFields`.
- The file is `{ schemaVersion, runId, paymentMode, simulated, runState, eventCount, lastSeq, events[] }`; each event is the docs/05 envelope plus `omittedFields`. There is no export timestamp, so the same committed state exports the same bytes.
- `packages/db/src/trace.ts` reads the run row and every committed event (pages of 500) in one REPEATABLE READ READ ONLY transaction, so an export of an active run is a consistent prefix of its commit order.
- The API validates its own output with `validateTrace` before sending it. A trace that does not validate is not sent (500 `internal`, or 422 `trace_too_large` past 5 MiB); only the rule name is logged.
- Only the operator session may export. No credential, the buyer bearer, a forged, expired or revoked session, and a malformed id all receive the same 404 `{"error":"not_found"}` (status, body and headers, apart from `Date`) as an unknown run. The principal is checked before the run is looked up, so a refusal cannot depend on whether the run exists. HEAD and other methods are 405 without consulting either. This differs on purpose from the other operator routes, which answer 401.
- `validateTrace` checks, in order: serialized size ≤ `LIMITS.traceExportBytes`; file `schemaVersion`; exact file shape; per event: `schemaVersion`, no unlisted data key, exact envelope shape (UUID run id, ISO timestamp, enum actor/type/entity, references without key-shaped hex runs or the `f402_` prefix), the file's run id, the file's payment mode, `seq === index + 1`, and the payload tripwire; then `eventCount`/`lastSeq`; then a scan of the serialized bytes for credential prefixes, Bearer values, URLs, backslashes, drive paths, PEM blocks and 64-digit hex runs. A rejection names a rule and a location, never a value.
- `pnpm trace:validate -- PATH [--run RUN_ID]` (`packages/contracts/src/cli/trace-validate.ts`) applies the same validator to a file (size checked before reading). `pnpm trace:export -- RUN_ID [--out PATH]` (`scripts/lab/trace-export.ts`, Node built-ins only) logs in with the lab's bootstrap code, downloads the export, revokes the session and writes the file under the ignored `.local/traces/` by default.

**Consequences.** The replay and the live timeline cannot drift apart in what they show. Adding a field to an event never exports it; exporting it needs a reviewed allowlist change. A real Base Sepolia trace will need an explicit, reviewed allowance for public chain identifiers (docs/05), which this slice does not add.

## ADR-067 — Scenario evidence records the tested revision and the exported trace

**Context.** M4's scenario summaries carried no commit, so they could not show which revision produced them, and docs/07 requires each scenario to export a safe trace.

**Decision.** `pnpm lab:scenarios` records `git rev-parse HEAD` and whether tracked files matched it (`git status --porcelain --untracked-files=no`) and passes both to the suite, which writes them into every `scenario-*.json` (`revision`, `treeClean`). Each scenario also fetches `GET /api/runs/:id/export` as the operator at the point its summary describes, validates the exact bytes, checks them for the lab's secrets and writes them as `trace-*.json`. New checks: `trace_exported_valid` (F1, F2), `trace_records_exit_without_result` (F3), `trace_exit_precedes_publication` (both F4 passes). Summary files are no longer prefixed `m4-`; the M4 files stay as the historical record.

**Consequences.** An evidence directory names its revision and can be rechecked offline with `pnpm trace:validate`. Untracked files do not affect `treeClean`, because the run itself writes untracked evidence.
