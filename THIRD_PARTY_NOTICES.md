# Third-party notices

This planning package contains original project specifications and a generated synthetic fixture. No source code or Git history from related projects was imported.

At M0, inventory the actual installed dependencies and licenses. Before distributing application bundles, preserve the licenses/notices required by those dependencies or adapted source. Generate the final inventory from the locked dependency graph rather than guessing license terms.

Required third-party notices and upstream reference links are distinct from GitHub commit authorship. Do not remove legally required attribution to enforce an owner-only contributor display.

The project itself is licensed under the MIT license in LICENSE.

## M0 dependency inventory (19 October 2026)
Generated with `pnpm licenses list --json` (and `--prod`) in `spikes/m0` from `pnpm-lock.yaml`. Nothing is bundled or redistributed yet; this records obligations for when it is. Regenerate it whenever the lockfile changes.

| License | All packages (167) | Production graph (117) |
| --- | --- | --- |
| MIT | 139 | 97 |
| Apache-2.0 | 13 | 9: @x402/core, @x402/evm, @x402/express, @x402/extensions, @x402/fetch 2.28.0; @opentelemetry/api 1.9.1; @signinwithethereum/siwe 4.2.1 and siwe-parser 4.2.1; temporal-spec 1.0.1 |
| ISC | 7 | 6: inherits, once, pg-int8, setprototypeof, split2, wrappy |
| BSD-3-Clause | 3 | 2: fast-uri 3.1.8, qs 6.16.1 |
| BSD-2-Clause | 1 | 1: apg-js 4.4.0 |
| Unlicense | 1 | 1: tweetnacl 1.0.3 |
| MIT OR CC0-1.0 | 1 | 1: type-fest 5.10.0 |
| MPL-2.0 | 2 | 0 (lightningcss 1.33.0, a Vite build dependency) |

Development-only Apache-2.0 packages: typescript 7.0.2 and its native binary package, expect-type, detect-libc.

Notes:
- The `@x402/*` npm tarballs contain no LICENSE or NOTICE file; their `license` field is Apache-2.0. The upstream repository (x402-foundation/x402, commit `6b6ee91f`) carries a NOTICE reading "Copyright 2026 x402 Foundation" with the Apache-2.0 grant. Reproduce it with any distributed bundle that includes x402 code.
- siwe, siwe-parser, apg-js, tweetnacl, and fast-uri enter only through `@x402/express` (via `@x402/extensions`); @opentelemetry/api is a pg-boss optional peer, and temporal-spec and type-fest come from pg-boss dependencies. ADR-017 removes `@x402/express` from the application, so the M1 graph should drop the first group; re-run the inventory then.
- MPL-2.0 lightningcss is a build tool and is not shipped in output today; recheck if the static replay bundles it.

## M1 dependency inventory (20 October 2026)
Generated with `pnpm licenses list --json` from `pnpm-lock.yaml`: `--recursive` for the whole workspace, `--prod --filter "@fulfill402/api..." --filter "@fulfill402/worker..." --filter "@fulfill402/buyer..."` for the service image, and `--prod --filter "@fulfill402/web..."` for the dashboard bundle. The lab image and the built dashboard are local artifacts; nothing is published or redistributed yet. Regenerate this whenever the lockfile changes.

| License | Whole workspace (185) | Service image production graph (101) | Dashboard bundle (4) |
| --- | --- | --- | --- |
| MIT | 157 | 91 | 4: react, react-dom, scheduler, zod |
| Apache-2.0 | 13 | 2: @opentelemetry/api 1.9.1, temporal-spec 1.0.1 | 0 |
| ISC | 7 | 6: inherits, once, pg-int8, setprototypeof, split2, wrappy | 0 |
| BSD-3-Clause | 3 | 1: qs 6.16.1 | 0 |
| BSD-2-Clause | 1 | 0 | 0 |
| Unlicense | 1 | 0 | 0 |
| MIT OR CC0-1.0 | 1 | 1: type-fest 5.10.0 | 0 |
| MPL-2.0 | 2 | 0 | 0 |

Notes:
- Compared with the M0 inventory, the whole workspace adds 18 MIT packages (React, Pino, Zod and their dependencies); every non-MIT package is one already listed for M0.
- The service image contains no `@x402/*` package and none of the siwe, apg-js, tweetnacl or fast-uri packages that `@x402/express` brings into the M0 spike. When M2 adds `@x402/core` and `@x402/evm` to the application, reproduce the upstream x402 NOTICE described above with any distributed bundle.
- MPL-2.0 lightningcss remains a build tool only; the dashboard bundle does not contain it.
