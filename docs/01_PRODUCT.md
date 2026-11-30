# 01 — Product requirements and scope

## Purpose

Give a technical reviewer a two-minute explanation and a reproducible demonstration of recovering a paid asynchronous purchase. Portfolio value is the primary goal. Customer research, revenue, or adoption metrics are not release prerequisites.

## Audience

Developers reviewing TypeScript, payments, backend reliability, or frontend work; engineers learning x402; maintainers evaluating reproducible recovery patterns.

## Primary story

The buyer purchases a deterministic report from a bundled synthetic CSV. The seller creates a durable intent before exposing payment requirements. After confirmed payment it admits a job. The connection or worker can fail. The same order and result remain recoverable.

Important correction to the seed: an order intent exists **before** the 402 challenge. Paid admission occurs **after** settlement confirmation. The UI must distinguish these two events.

## User-facing controls

Exactly four:

1. Drop response after payment and paid admission commit.
2. Submit the same purchase twice.
3. Crash worker at a named processing checkpoint.
4. Restart and recover the worker/job.

A normal purchase action and selection of an existing recorded walkthrough are ordinary navigation, not additional fault scenarios. Full service/container restart is a documented CLI exercise under scenario 4.

## Required behavior

| ID  | Requirement                                                                            | Evidence                                                                                     |
| --- | -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| P01 | Fixed synthetic input generates a canonical JSON analysis report                       | Golden fixture comparison                                                                    |
| P02 | Repeated logical purchase returns the same order                                       | Concurrent duplicate integration test                                                        |
| P03 | Invalid requests fail before requesting payment                                        | API tests                                                                                    |
| P04 | Default payment simulation is prominent and requires no wallet                         | Fresh-clone simulated demo                                                                   |
| P05 | Official SDK testnet path exists and is independently exercised                        | Redacted receipt and real testnet trace                                                      |
| P06 | Lost response does not cause automatic second authorization                            | Buyer journal and recovery test                                                              |
| P07 | Worker process can actually stop and later recover                                     | PID/attempt evidence and scenario trace                                                      |
| P08 | Order, payment, attempts, events, and result survive service restart                   | Same Postgres volume; integration test                                                       |
| P09 | Unauthorized callers cannot read results or invoke controls                            | Negative security tests                                                                      |
| P10 | Timeline reconnects without losing committed events                                    | Cursor concurrency/reconnect test                                                            |
| P11 | Logs and replay contain no usable credentials                                          | Redaction tests and artifact inspection                                                      |
| P12 | Public walkthrough has no live backend privileges                                      | Static build and network inspection                                                          |
| P13 | A stranger can reproduce the four controls                                             | Fresh-clone checklist                                                                        |
| P14 | Default-branch implementation history is owner-authored through controlled integration | Author/committer/trailer inspection; task branches may contain non-owner contributor commits |

## Supported limits

- One active live run at a time; one buyer principal and one seller.
- One immutable fixture dataset; no uploads.
- Request body <= 16 KiB, trace export <= 5 MiB, report <= 64 KiB.
- Fixed report version and fixed per-order atomic token amount.
- Testnet price candidate: 10,000 base units of a 6-decimal test token (0.01 test USDC), verified against official deployment metadata at M0.
- At most three execution attempts per order; exhaustion is a visible failed job requiring manual review.
- Results remain until the owner explicitly resets local demo data; no deletion or volume reset during recovery.
- No uptime, security, performance, or finality certification.

## Non-goals

Marketplace, multiple sellers or buyers, hosted mutable public lab, production mainnet, generic workflow engine, LLM buyer, arbitrary data/code, automatic refunds, escrow, quality arbitration, horizontal scale, universal exactly-once effects, chain-reorg repair, database backup/disaster recovery.

## Definition of done

All P01–P14 are satisfied; the four scenarios have reproducible evidence; the optional testnet path is verified by the maintainer; the default simulated quickstart works without secrets; a real sanitized recording powers the public replay; docs match commands; release checklist gates pass.

The real testnet profile is optional **for users**, not optional evidence for maintainers who advertise a verified integration.

## Portfolio claim

“Built an x402 resilience lab demonstrating idempotent purchase recovery, durable job admission, retried execution, fenced result publication, and an interactive event timeline.”

Do not claim customers, production usage, security auditing, or unrestricted protocol compatibility.
