# Fulfill402

**A crash-recovery playground for paid AI-agent jobs over x402.**

**Status: repository bootstrap prepared — application implementation has not started.**
Maintained by [zoeydevops](https://github.com/zoeydevops). Licensed under MIT.

Fulfill402 will demonstrate a deterministic buyer purchasing one CSV analysis report, losing its connection, surviving worker failure, and recovering the same purchase.

The project has two planned entry points:
- A local lab with real application events and four controlled scenario buttons.
- A static, read-only walkthrough backed by a sanitized recorded run.

The default local payment mode is explicitly simulated. The optional real integration targets Base Sepolia testnet using the official x402 SDK. Simulated events must never be presented as on-chain settlement.

**Begin with [START_HERE.md](START_HERE.md).** For Claude cloud, use the [cloud guide](docs/CLAUDE_CLOUD.md), [owner setup](docs/OWNER_SETUP.md), and [first M0 task](docs/tasks/M0_CLAUDE_TASK.md). Current state and the next assignment are in [HANDOFF.md](HANDOFF.md).

## Current contents

The implementation specification, architecture, build playbook, launch checklist, task-branch and owner-integration policy, repository templates, and a synthetic fixture are included. No application commands or CI badges are advertised as working yet.

## What v1 will demonstrate

Persistent order identity, payment reconciliation, durable job admission, at-least-once worker attempts, fenced result publication, authenticated result access, and inspectable recovery.

## What v1 will not claim

Production readiness, audited wallet security, universal exactly-once execution, automatic refunds, chain finality, broad x402 compatibility, or protection against database loss.

See [scope](docs/01_PRODUCT.md), [guarantees](docs/04_PAYMENTS_AND_RECOVERY.md), and [launch gates](docs/11_GITHUB_LAUNCH_CHECKLIST.md).

