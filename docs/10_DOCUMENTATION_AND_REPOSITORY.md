# 10 — Repository and documentation plan

## Target source layout

| Path                        | Purpose                                                            |
| --------------------------- | ------------------------------------------------------------------ |
| apps/api/src/               | Express routes, local auth, startup, settlement-reconciler hosting |
| apps/api/src/domain/        | Explicit order/payment/attempt transitions                         |
| apps/worker/src/            | Pure job handler and fenced result publication                     |
| apps/worker/src/supervisor/ | Fixed child process lifecycle and lab commands                     |
| apps/buyer/src/             | Deterministic client, private journal, recovery policy             |
| apps/web/src/               | React dashboard and shared trace renderer                          |
| apps/web/src/replay/        | Static recorded-data source                                        |
| packages/contracts/src/     | Runtime schemas, DTOs, event versions, safe errors                 |
| packages/db/src/            | Parameterized repositories, transaction helpers                    |
| packages/db/migrations/     | Ordered SQL migrations                                             |
| packages/payments/src/      | Simulated and SDK-backed adapters plus policy                      |
| packages/report/src/        | CSV validation and canonical report generator                      |
| packages/lab/src/           | Checkpoint/command contracts; no generic remote execution          |
| fixtures/                   | Synthetic input and expected report                                |
| tests/integration/          | Real Postgres and recovery tests                                   |
| tests/e2e/                  | Playwright live/replay tests                                       |
| tests/fixtures/             | Safe fake/RPC responses and scenario data                          |
| scripts/                    | Node setup, doctor, Compose wrappers, export checks                |
| docs/evidence/              | Version pins, redacted run summaries, measured checks              |
| docs/replay/                | Sanitized actual trace assets                                      |
| docs/media/                 | Actual screenshots/video reference                                 |
| .github/workflows/          | Working CI and static replay deployment added after scripts exist  |
| .local/                     | Ignored runtime credentials and buyer journals                     |
| compose.yaml                | Loopback lab services and persistent volumes                       |

The planning package does not create empty production files merely to look implemented. Create each path when its milestone uses it.

## Documentation deliverables

| Document                        | Reader question                                                            |
| ------------------------------- | -------------------------------------------------------------------------- |
| README                          | What is this, why is it interesting, how do I run it?                      |
| START_HERE                      | In what order do I build it?                                               |
| Architecture/state/payment docs | Where are atomicity and recovery boundaries?                               |
| Quickstart                      | What does a clean machine need?                                            |
| Scenarios                       | How can I reproduce each failure?                                          |
| Base Sepolia guide              | What is real, how do I configure a test wallet, what evidence is captured? |
| Guarantees/limitations          | Which claims can I rely on?                                                |
| Security                        | Where are secrets, controls, and trust boundaries?                         |
| Compatibility evidence          | Which versions and APIs were actually tested?                              |
| Contributing                    | How can someone report or propose a change?                                |
| Release notes                   | What exists in this version and what remains limited?                      |
| HANDOFF                         | What should the next coding session do?                                    |

## README content at launch

1. One-sentence purpose and accurate status.
2. Short video/GIF or screenshot of the actual UI.
3. Link to read-only recorded demo.
4. Three-step quickstart that was tested on a clean environment.
5. What the four controls do.
6. Architecture diagram and links to detailed semantics.
7. Simulation versus testnet explanation.
8. Supported versions and real testnet evidence.
9. Guarantees and limitations.
10. Test commands, contribution policy, license, maintainer.

Only include badges for real workflows and releases. No stars, users, uptime, or adoption claims without evidence.

## Documentation maintenance

A behavior change updates the corresponding contract and scenario. A new trace schema needs a version and parser migration. Runtime commands in README must match root package scripts. Unknown SDK behavior is a compatibility gate, not an undocumented assumption.

Use ordinary Markdown and Mermaid. Avoid screenshots of secrets or external paid services. Preserve third-party license notices and source references for adapted code.
