# M7 — authorship, tracked-file and evidence audit

| Field | Value |
| --- | --- |
| Date | 2026-11-11 |
| Base commit (BASE) | `2297f2142c41c94aadf3277982189934c7157d5b` |
| Branch | `packet`, an isolated builder clone with no remote. A6–A8, the branch probe and a remote-ref A4 were re-run in the shared repository on `agent/fulfill402-m7-1055` at `4913c11`, the integrated Wave 1 candidate. The results below are from that re-run. |
| Git | `git version 2.53.0.windows.3` |
| Host | Windows 11, Git Bash (MINGW64); Node `v24.22.0`, pnpm `12.14.0` from `C:/Users/Zoey/Hermes/tools/fulfill402-gate` |
| Owner identity | `ZoeyDevOps <299224361+ZoeyDevOps@users.noreply.github.com>` |

Method: read-only. Every command was run from the worktree root with `BASE=2297f2142c41c94aadf3277982189934c7157d5b`. Nothing was fetched, deleted, rewritten or committed, and no matched value is reproduced here or was printed during the run. The only file written is this one.

Reading the tables: a pipe character inside a command is escaped as `\|` so the Markdown table renders; run the commands with a plain `|`. For `grep`-style checks exit `1` means "no match", which is the expected clean result.

### Scan patterns (exact)

Three rows bind a pattern set instead of spelling it inside the cell. Copy these two definitions into the shell
before running the command in the table; nothing else in the rows is abbreviated:

```bash
SHAPES='f402_session_[0-9a-f]{64}|f402_buyer_[0-9a-f]{64}|-{5}BEGIN [A-Z ]*PRIVATE KEY|ghp_[A-Za-z0-9]{36}|AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9]{20,}|0x[0-9a-fA-F]{130}|0x[0-9a-fA-F]{64}|postgres(ql)?://[^:@/ ]+:[^@/ ]+@|Bearer [A-Za-z0-9._-]{16,}|([Pp]assword|PASSWORD|[Ss]ecret|SECRET|[Tt]oken|TOKEN|[Cc]ode|CODE)[^A-Za-z0-9_]{0,2}[:=]?[^0-9a-fA-F]{0,2}[0-9a-f]{32,64}|^[0-9a-f]{32,64}$'
DIGEST='f402_buyer_[0-9a-f]{64}|Bearer [A-Za-z0-9._-]{8,}|\b[0-9a-f]{64}\b|0x[0-9a-fA-F]{130}'
```

`SHAPES` is the value the CI job runs through `scripts/ci/secret-scan.sh`, so a reader and the pipeline scan the
same shapes. The rows below were re-run with these exact definitions on 11 November 2026; where an earlier draft of
this document recorded a different count, the number here is the one the command now prints.

`SHAPES` above is quoted from `scripts/ci/secret-scan.sh` and is the same expression the CI job runs, so the table's counts and the pipeline agree. It grew three times after review found the set incomplete: the operator session token the API mints
(`f402_session_` and 64 hex, `apps/api/src/auth.ts`); a bare 32-byte `0x` private key; a credential
assignment whose name may be any case and whose separator may be `=` or a JSON colon with quotes
(`DB_RUNTIME_PASSWORD=`, `"code":"…"`, `password=…`); a generic `Bearer` credential; and a bare 32-to-64
hex value alone on a line, which is the shape `scripts/lab/init.ts` writes into its gitignored files.
`bash scripts/ci/secret-scan.sh selftest` proves all sixteen shapes are detected and nine plain-text
controls are not; CI runs that self-test before the real scan.
token the API mints (`f402_session_` and 64 hex, `apps/api/src/auth.ts`), a bare 32-byte `0x` private key, a
credential assignment whatever the case of its name (`DB_RUNTIME_PASSWORD=`, `operatorBootstrapCode:`), a
generic `Bearer` credential, and a bare 32-to-64 hex value alone on a line — which is the shape
`scripts/lab/init.ts` writes into its gitignored files. `bash scripts/ci/secret-scan.sh selftest` proves all
sixteen shapes are detected and nine plain-text controls are not; CI runs that self-test before the real scan.

Exemptions are pinned by file content, not by line: `REVIEWED_FILES` holds `path:git-hash-object` for each file
whose every match was reviewed, so editing a pinned file — appending a key body under a reviewed PEM header,
replacing a fixture value, adding one line — changes its hash and the scan fails with `reviewed file changed
since review`. Three controls were run against the committed scanner: a base64 body inserted under the PEM
header in `apps/api/test/integration/export.test.ts` (exit 2, file changed), `DB_RUNTIME_PASSWORD=` with 64 hex
appended to `SECURITY.md` (exit 1, unreviewed shape), and a bare 32-hex line appended to `CONTRIBUTING.md`
(exit 1). The clean tree exits 0. This is a backstop against accidental commits, not a secret detector: a shape
scan cannot tell a random 64-hex password from a SHA-256 digest, which is why benign matches are pinned file by
file and classified below.

## Authorship

| # | Command | Exit | Result |
| --- | --- | --- | --- |
| A1 | `git rev-list --count $BASE` | 0 | 54 commits reachable from BASE. |
| A2 | `git log --format='%an <%ae>' $BASE \| sort \| uniq -c` | 0 | 54 author-identity occurrences, exactly one identity: `ZoeyDevOps <299224361+ZoeyDevOps@users.noreply.github.com>` (54 of 54 commits). All authors are the owner identity; there is no assistant author. |
| A3 | `git log --format='%cn <%ce>' $BASE \| sort \| uniq -c` | 0 | 43 commits committed by `ZoeyDevOps <299224361+ZoeyDevOps@users.noreply.github.com>`; **11 commits** committed by `GitHub <noreply@github.com>` (the merge button). 43 + 11 = 54. |
| A4 | `git log --format=%B $BASE \| grep -icE '^(co-authored-by\|signed-off-by\|generated-by\|assisted-by):'` | 1 | `0` — no attribution or sign-off trailer lines in any commit body (no match, expected clean result). |
| A5 | `git log --format='%h %s%n%b' $BASE \| grep -inE 'claude\|anthropic\|codex\|openai\|copilot\|chatgpt\|generated with'` | 0 | One match: `eca5c03 Bootstrap Fulfill402 planning and Claude cloud workflow`. It is a document reference, not attribution: that commit adds `docs/CLAUDE_CLOUD.md` (verified with `git show --stat`). No `anthropic`, `openai`, `codex`, `copilot`, `chatgpt` or "generated with" text and no provider trailer anywhere. |
| A6 | `git for-each-ref --format='%(refname)' refs/heads refs/remotes` | 0 | 20 local branches (`main`, task branches `agent/*`, `fix/*`, and `sonnet-m3-baseline`) and 8 remote-tracking refs under `origin/`: `HEAD`, `main`, `agent/fulfill402-m6-handoff`, `integration/m0-compatibility`, `task/m1-foundation`, `task/m2-purchase`, `task/m3-durable-execution`, `claude/dreamy-fermat-fedv65`. These are the remote-tracking refs as of this repository's last fetch. No fetch was run. |
| A7 | `git log --all --format='%an <%ae>' \| sort \| uniq -c` | 0 | Two identities: 72 commits by `ZoeyDevOps <299224361+ZoeyDevOps@users.noreply.github.com>` and **12 commits by `Claude <noreply@anthropic.com>`**. The same command with `--remotes` gives 56 and 12, and with `--branches` (local branches only) gives 69 and 0. The `--all` total grows as task branches are added; the 12 is stable. |
| A8 | `for e in $(git log --all --format='%ae' \| sort -u \| grep -v '^299224361+ZoeyDevOps@users.noreply.github.com$'); do for sha in $(git log --all --author="$e" --format=%h); do git branch -r --contains $sha; git merge-base --is-ancestor $sha $BASE; done; done` | 1 | The loop's exit is the last `merge-base --is-ancestor`, and `1` means "not an ancestor", which is the expected clean result. One non-owner identity, `noreply@anthropic.com`, with 12 commits. Each commit is on exactly one remote-tracking branch: `origin/task/m1-foundation` 4 (`0b24d7c`, `2342844`, `ebf246d`, `7d63782`), `origin/task/m2-purchase` 2 (`5405ee1`, `fbd3835`; that branch also has 1 owner commit beyond BASE), `origin/task/m3-durable-execution` 4 (`f19323c`, `cbdf382`, `36e14e2`, `c3eaf6e`), `origin/claude/dreamy-fermat-fedv65` 2 (`f603eab`, `b18d752`). `git merge-base --is-ancestor <sha> $BASE` exited `1` for all 12, so none is in main's history. The loop runs every commit rather than only the first one per identity (`head -1`), so all 12 are checked. |

Remote-ref A4: `git log --remotes --format=%B \| grep -icE '^(co-authored-by\|signed-off-by\|generated-by\|assisted-by):'` printed `0` (exit 1). The 12 assistant-authored commits carry no attribution trailer. Their author field is still the assistant identity.

The first run of this audit was made in the isolated builder clone. Its branch probe (`git rev-parse --verify -q refs/remotes/origin/<branch>`) returned exit `1` for all four branches named in the brief, because that clone had no remote. The shared repository shows all four (A6, A8).

## Tracked files and secrets

| # | Command | Exit | Result |
| --- | --- | --- | --- |
| B1 | `git ls-files \| grep -inE '(^\|/)[.]env\|[.](pem\|key\|p12\|pfx)$\|id_rsa\|(^\|/)[.]local/'` | 1 | No match: no `.env`, `.env.*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa` or `.local/` path is tracked. |
| B2 | `git grep -nIE "$SHAPES" $BASE \| cut -d: -f1-3` | 0 | **15 matching lines in 12 tracked files** at `BASE`, each classified in the table below. No hit is a live credential. On the branch itself `bash scripts/ci/secret-scan.sh tracked` prints `secret-scan: tracked files clean (every match is in a content-pinned reviewed file)` and exits 0: twelve files are pinned by `path:git hash-object` in `REVIEWED_FILES`, and editing any pinned file invalidates its pin.
| B3 | `git log --all -G"$SHAPES" --format='%h %an %s'` | 0 | **14 commits**, listed below: 10 by the owner identity and 4 authored `Claude <noreply@anthropic.com>` on the historical branches (A7). Every match is a detector pattern, a test fixture, a public event topic or the `.env` writer template — not a committed credential. The count moves whenever the pattern set does, which is why this document quotes the expression and re-states the number rather than carrying one forward.
| B4 | `git check-ignore -v .env .env.local .local/x node_modules/x a.trace.raw.json test-results/x playwright-report/x k.pem` | 0 | All 8 paths ignored, one rule line each: `.gitignore:8:.env`, `:9:.env.*` (`.env.local`), `:11:.local/`, `:1:node_modules/`, `:13:*.trace.raw.json`, `:7:test-results/`, `:6:playwright-report/`, `:21:*.pem`. Every probe was ignored. |
| B5 | `git grep -nE 'docker[.]sock\|privileged' $BASE -- compose.yaml Dockerfile` | 0 | One hit, a prose comment: `compose.yaml:4` — "No service mounts the Docker socket, runs privileged, or accepts commands." No `docker.sock` mount and no `privileged:` setting in either file. |
| B6 | `git ls-files CLAUDE.md .claude BLOCKED.md` | 0 | Three tracked paths: `.claude/settings.json`, `BLOCKED.md`, `CLAUDE.md`. Recorded as an observation; nothing was changed. |

### B2 hit classification

| Path:line | Rule that matched | Classification |
| --- | --- | --- |
| `apps/api/test/integration/export.test.ts:45` | PEM header | Deliberate test seed: the string is only the PEM header line in a `pem` field of a sanitizer fixture; no key body. |
| `apps/web/test/unit/replay-bundle.test.ts:23` | postgres URL with password | Deliberate test seed: a `DATABASE_URL` entry of the `SEEDED` constant, whose comment states "Fixed dummy values shaped like lab secrets; none is a real credential". |
| `docs/evidence/m4-scenarios.md:10` | postgres URL with password | Not a test file: the recorded command line `F402_TEST_ADMIN_URL=... pnpm lab:scenarios` for the disposable container on `127.0.0.1:55442` (2026-11-05). The password self-describes as throwaway and the container was fresh and disposable; no live system uses it. Owner decision whether to replace it with a placeholder in the document. |
| `packages/contracts/test/unit/safe-payload.test.ts:13` | PEM header | Deliberate test seed: fixed PEM-header fixture for the payload sanitizer test. |
| `packages/contracts/test/unit/trace.test.ts:150` | PEM header | Deliberate test seed: one element of an array of fixture strings that the trace validator must reject. |
| `packages/contracts/test/unit/trace.test.ts:158` | AWS key id | Deliberate test seed: fake `AKIA`-prefixed id inside the `shapes` fixture array of the same validator test. |
| `packages/payments/src/chain-evidence.ts:5` | 64-hex `0x` value | Public constant, not a secret: the ERC-20 `Transfer` event topic, `keccak256("Transfer(address,address,uint256)")`, checked against viem in the tests. |
| `packages/payments/src/chain-evidence.ts:6` | 64-hex `0x` value | Public constant: the EIP-3009 `AuthorizationUsed` event topic, same source file and test. |
| `scripts/lab/test/doctor.test.ts:17` | postgres URL with password | Deliberate test seed: the `LEAK` constant that proves `lab:doctor` reports a leaked database URL. |
| `scripts/m0/postgres17-native.sh:62` | postgres URL with password | Not a credential: the matched text is the `printf` format template that interpolates the role, a freshly generated password, the port and the database name into the ignored `.env` file at run time. |
| `spikes/m0/test/evidence.test.ts:78` | postgres URL with password | Deliberate test seed: fixture row of the "URL with credentials" detection case. |
| `spikes/m0/test/evidence.test.ts:79` | PEM header | Deliberate test seed: fixture row of the "PEM block" detection case. |
| `apps/api/test/integration/startup.test.ts:67` | credential assignment | Deliberate negative fixture: `wrong_password` set to a fixed 32-hex value the startup test expects to be refused. |
| `fixtures/expected-report.sha256` | bare hex line | The golden report's SHA-256. A digest, not a credential; it is a whole-file value, which is why the bare-value rule matches it. |
| `packages/db/test/unit/migrations.test.ts:55` | credential assignment | Deliberate fixture: a fixed 32-hex `password` constant used to build a connection string in a migration test. |

### B3 commits whose diff matches the secret shapes

| Commit | Author | Subject |
| --- | --- | --- |
| `9fe0e58` | ZoeyDevOps | M6b: static replay of the recorded F1-F4 runs, its static-only proof and walkthrough recorder |
| `e68535b` | ZoeyDevOps | Hold the trace export to per-key vocabularies and canonical bytes, and type the writers' reasons |
| `8e2c65f` | ZoeyDevOps | Export a run's committed events as a validated fulfill402.trace.v1 file through the dashboard's allowlist, and record each scenario's trace and tested revision |
| `9ed8241` | ZoeyDevOps | Record M4 decisions, scenario evidence and integration results at 00f1bee |
| `e298cbf` | ZoeyDevOps | Add wired settlement reconciliation, chain evidence, result reads and restart/upgrade proofs (M3b) |
| `a1ed0f0` | ZoeyDevOps | FULFILL402-M3-v2: FULFILL402 M3 — durable execution and recovery (pass 2, conductor-assigned) |
| `033318e` | ZoeyDevOps | Add durable execution, fenced results and settlement reconciliation |
| `0e84a54` | ZoeyDevOps | Add the workspace, persistence, and deterministic report foundation |
| `5af83ad` | ZoeyDevOps | Verify M0 payment, database, and queue compatibility |
| `c3eaf6e` | Claude | M3 checkpoint: durable dispatch, fenced execution, stored results |
| `7d63782` | Claude | Build the M1 workspace, persistence and deterministic report |
| `f603eab` | Claude | Require buyer credential for M0 recovery and harden evidence guard |
| `b18d752` | Claude | Add M0 compatibility spikes, pins, and evidence |

These are the commits that introduced the fixtures, the validator's shape table and the `.env` writer template. None of the nine adds a value that would work against a live service. The three assistant-authored ones are the M0 spike and M1 work that the owner re-committed on `main` as `5af83ad`, `0e84a54` and later commits, so the same fixture content exists twice in history under two authors.

## Evidence, traces and replay bundle

| # | Command | Exit | Result |
| --- | --- | --- | --- |
| C1 | `pnpm trace:validate -- docs/evidence/m6/8e2c65f/trace-F1.json` | 0 | `trace:validate: valid fulfill402.trace.v1 run b97797c0-71ec-43bc-92be-582cfbe07684 (simulated, ACTIVE), 16 events, seq 1..16` |
| C2 | `pnpm trace:validate -- docs/evidence/m6/8e2c65f/trace-F2.json` | 0 | `valid ... run 02dd2730-30a6-49e0-a41f-1b617666438f (simulated, ACTIVE), 14 events, seq 1..14` |
| C3 | `pnpm trace:validate -- docs/evidence/m6/8e2c65f/trace-F3.json` | 0 | `valid ... run b665b211-5ec6-4d0a-a98c-26fdcba73777 (simulated, ACTIVE), 14 events, seq 1..14` |
| C4 | `pnpm trace:validate -- docs/evidence/m6/8e2c65f/trace-F4-full-restart.json` | 0 | `valid ... run c617075e-862e-4af5-938b-a5aaa57d93b2 (simulated, ACTIVE), 19 events, seq 1..19` |
| C5 | `pnpm trace:validate -- docs/evidence/m6/8e2c65f/trace-F4-restart-worker.json` | 0 | `valid ... run b665b211-5ec6-4d0a-a98c-26fdcba73777 (simulated, ACTIVE), 21 events, seq 1..21` |
| C6 | `git grep -cIE "$DIGEST" $BASE -- docs/evidence` | 0 | **18 files, 24 matching lines**, broken down below. Every 64-hex value is a SHA-256 digest; the remaining lines are prose describing the `Bearer` scheme. No token, key or password value. |
| C7 | `pnpm replay:build` | 0 | `vite v8.3.4`, 127 modules transformed, `built in 104ms`; wrote `apps/web/build/replay` (index.html, `traces/index.json` + 5 trace JSONs, one CSS and one JS asset). Build output stays under the gitignored `apps/web/build` (`.gitignore:4:build/`). |
| C8 | `grep -rlE "$SHAPES" apps/web/build/replay` | 1 | No match, exit 1 — the built bundle contains no secret shape. A wider prose pattern (`prefix\|Bearer \|PEM header\|postgres URL`) does match one file, `assets/index-Btm8z9IJ.js`, because the bundle ships its own redaction rules as strings (the `/f402_/i` prefix rule, a `Bearer` rule label, the `-----BEGIN` scanner literal); that is a rule table, not a credential, and it is why the strict shape scan is the one recorded as the result. |
| C9 | `find apps/web/build/replay -name '*.map'` | 0 | No output: no source maps in the bundle. |
| C10 | `grep -rl 'lab-controls' apps/web/build/replay` | 1 | No match: the public replay contains no lab-controls reference (expected clean result). |

### C6 breakdown (`docs/evidence`)

| File | Lines | What matched |
| --- | --- | --- |
| `bootstrap.md` | 1 | SHA-256 digest quoted in prose (baseline hash verification). |
| `compatibility.md` | 3 | One container image index digest plus two prose lines describing the token shape and the `Bearer` scheme. |
| `m0-integration.json` | 4 | `sha256:` values under keys `nodeImageDigest`, `postgresImageDigest`, `install`, `check`. |
| `m1/README.md` | 1 | SHA-256 of the unchanged 574-byte report output. |
| `m1/independent-review.json` | 1 | Key `sha256`. |
| `m1/report.json` | 2 | Keys `datasetSha256`, `sha256`. |
| `m3a-integration-4073b3a.md` | 1 | Disposable container image digest. |
| `m3b-integration-70b6ca8.md` | 1 | One match on that line (digest or `Bearer` prose); the file also records the 24.19.0 toolchain. |
| `m3b-integration.md` | 1 | One match on that line, same file family as above. |
| `m4-integration-00f1bee.md` | 1 | Disposable container image digest. |
| `m4-integration-8972eea.md` | 1 | Disposable container image digest. |
| `m4-scenario-F1.json` | 1 | Key `resultSha256`. |
| `m4-scenario-F4-restart-worker.json` | 1 | Key `resultSha256`. |
| `m4-scenarios.md` | 1 | Disposable container image digest. |
| `m6/8e2c65f/scenario-F1.json` | 1 | Key `resultSha256`. |
| `m6/8e2c65f/scenario-F4-restart-worker.json` | 1 | Key `resultSha256`. |
| `m6/README.md` | 1 | Walkthrough recording SHA-256. |
| `m6/a1415a2/walkthrough/walkthrough.json` | 1 | Key `sha256` (recording digest). |
| **total** | **24** | 18 files. |

Side effects of the prescribed commands, recorded for completeness: the worktree had no `node_modules`, so the first `pnpm trace:validate` performed an implicit workspace install into the gitignored `node_modules` (190 packages), and `pnpm replay:build` wrote the gitignored `apps/web/build`. `git status --porcelain -uall` lists this audit file and nothing else; the default (directory-collapsing) form prints the single entry `?? docs/evidence/m7/`, which is this file's parent directory.

## Findings

| # | Finding | Severity (blocking/owner decision/info) | Owner (Zoey/assistant) | Action |
| --- | --- | --- | --- | --- |
| F1 | Four remote branches carry 12 commits authored `Claude <noreply@anthropic.com>`: `task/m1-foundation` 4, `task/m2-purchase` 2, `task/m3-durable-execution` 4, `claude/dreamy-fermat-fedv65` 2. None is an ancestor of BASE (A8). The count comes from this repository's remote-tracking refs as of its last fetch. | owner decision | Zoey | Delete the four branches on GitHub before publication; their PR pages stay visible after the branches are deleted. Check GitHub for any branch created since the last fetch. |
| F2 | 11 of 54 commits in main's history carry committer `GitHub <noreply@github.com>` — the merge button, not an assistant. Authors on all 54 commits are the owner identity (A2). | owner decision | Zoey | Accept as the record of merges performed through the GitHub UI; no history rewrite. Mention it in the launch checklist so the committer column is not mistaken for third-party authorship. |
| F3 | Tool-named files are tracked by repository policy: `CLAUDE.md`, `.claude/settings.json`, `BLOCKED.md`. | owner decision | Zoey | Decide whether these stay public in the release tree. No change made; deleting or moving them is a governance decision outside this packet. |
| F4 | No commit body contains a `Co-Authored-By`, `Signed-off-by`, `Generated-by` or `Assisted-by` trailer (A4 = 0). | info | assistant | None; keep it that way for later milestones. |
| F5 | The only provider-name string in the log is `eca5c03`'s subject, a reference to the tracked `docs/CLAUDE_CLOUD.md` guide, not attribution (A5). | info | assistant | None. |
| F6 | No `.env`, key, certificate, `id_rsa` or `.local/` path is tracked (B1, 0 hits). | info | assistant | None. |
| F7 | 15 secret-shape hits exist, all of them test fixtures, detector tables, two public event topics or a `printf` template; the one documented literal, `docs/evidence/m4-scenarios.md:10`, is a throwaway password for a disposable `127.0.0.1:55442` container that no longer exists. | owner decision | Zoey | Decide whether to replace the documented throwaway value with a placeholder in the evidence document. Nothing here is a live credential, so this is not blocking and no value was printed. |
| F8 | History scan finds fourteen commits whose diffs match the secret shapes: `9fe0e58`, `e68535b`, `8e2c65f`, `9ed8241`, `e298cbf`, `a1ed0f0`, `033318e`, `0e84a54`, `5af83ad` by the owner identity and `c3eaf6e`, `7d63782`, `f603eab`, `b18d752` by `Claude <noreply@anthropic.com>` on the historical branches, plus `eca5c03` (the bootstrap commit that adds `docs/CLAUDE_CLOUD.md`, whose text carries a credential-shaped example). Every one is a fixture, a detector table or the `.env` writer template. No credential was ever committed. | info | assistant | None; no history rewrite is warranted. |
| F9 | All probed sensitive paths are ignored by the rules at `.gitignore` lines 1, 6, 7, 8, 9, 11, 13 and 21 (B4). | info | assistant | None. |
| F10 | `compose.yaml:4` is the only `docker.sock`/`privileged` hit and it is the sentence stating neither is used; no mount or flag exists (B5). | info | assistant | None. |
| F11 | All five M6 traces validate as `fulfill402.trace.v1`, simulated, with contiguous `seq` from 1 (C1–C5). | info | assistant | None. |
| F12 | All 24 matching lines under `docs/evidence` are SHA-256 digests (container image, dataset, result, recording) or prose about the scan rules (C6). | info | assistant | None. |
| F13 | `pnpm replay:build` succeeds; the bundle has no source maps and no `lab-controls` reference; its only prefix/Bearer/PEM strings are its own redaction rules (C7–C10). | info | assistant | None. |
| F14 | Prescribed commands had two ignored side effects: an implicit pnpm install into `node_modules` and the `apps/web/build` output. `git status --porcelain` lists only this audit file. | info | assistant | None; both paths are gitignored and neither is staged. |

No blocking finding was raised: no live credential, no assistant author in main's history, and no unignored secret path. The assistant-authored commits exist only on the four remote branches in F1, and deleting those branches is the owner's step before publication.
