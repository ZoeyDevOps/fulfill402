# Third-party notices

This planning package contains original project specifications and a generated synthetic fixture. No source code or Git history from related projects was imported.

At M0, inventory the actual installed dependencies and licenses. Before distributing application bundles, preserve the licenses/notices required by those dependencies or adapted source. Generate the final inventory from the locked dependency graph rather than guessing license terms.

Required third-party notices and upstream reference links are distinct from GitHub commit authorship. Do not remove legally required attribution to enforce an owner-only contributor display.

The project itself is licensed under the MIT license in LICENSE.

## M0 dependency inventory (19 October 2026)

Generated with `pnpm licenses list --json` (and `--prod`) in `spikes/m0` from `pnpm-lock.yaml`. Nothing is bundled or redistributed yet; this records obligations for when it is. Regenerate it whenever the lockfile changes.

| License        | All packages (167) | Production graph (117)                                                                                                                                                             |
| -------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MIT            | 139                | 97                                                                                                                                                                                 |
| Apache-2.0     | 13                 | 9: @x402/core, @x402/evm, @x402/express, @x402/extensions, @x402/fetch 2.28.0; @opentelemetry/api 1.9.1; @signinwithethereum/siwe 4.2.1 and siwe-parser 4.2.1; temporal-spec 1.0.1 |
| ISC            | 7                  | 6: inherits, once, pg-int8, setprototypeof, split2, wrappy                                                                                                                         |
| BSD-3-Clause   | 3                  | 2: fast-uri 3.1.9, qs 6.16.1                                                                                                                                                       |
| BSD-2-Clause   | 1                  | 1: apg-js 4.4.0                                                                                                                                                                    |
| Unlicense      | 1                  | 1: tweetnacl 1.0.3                                                                                                                                                                 |
| MIT OR CC0-1.0 | 1                  | 1: type-fest 5.10.0                                                                                                                                                                |
| MPL-2.0        | 2                  | 0 (lightningcss 1.33.0, a Vite build dependency)                                                                                                                                   |

Development-only Apache-2.0 packages: typescript 7.0.2 and its native binary package, expect-type, detect-libc.

Notes:

- The `@x402/*` npm tarballs contain no LICENSE or NOTICE file; their `license` field is Apache-2.0. The upstream repository (x402-foundation/x402, commit `6b6ee91f`) carries a NOTICE reading "Copyright 2026 x402 Foundation" with the Apache-2.0 grant. Reproduce it with any distributed bundle that includes x402 code.
- siwe, siwe-parser, apg-js, tweetnacl, and fast-uri enter only through `@x402/express` (via `@x402/extensions`); @opentelemetry/api is a pg-boss optional peer, and temporal-spec and type-fest come from pg-boss dependencies. ADR-017 removes `@x402/express` from the application, so the M1 graph should drop the first group; re-run the inventory then.
- MPL-2.0 lightningcss is a build tool and is not shipped in output today; recheck if the static replay bundles it.

## M1 dependency inventory (20 October 2026)

Generated with `pnpm licenses list --json` from `pnpm-lock.yaml`: `--recursive` for the whole workspace, `--prod --filter "@fulfill402/api..." --filter "@fulfill402/worker..." --filter "@fulfill402/buyer..."` for the service image, and `--prod --filter "@fulfill402/web..."` for the dashboard bundle. The lab image and the built dashboard are local artifacts; nothing is published or redistributed yet. Regenerate this whenever the lockfile changes. The whole-workspace count rose from 190 to 282 when the
release added its pinned development toolchain (prettier, eslint, typescript-eslint and @eslint/js); those
packages are development-only and appear in neither production graph, so no new obligation attaches to a
distributed bundle.

| License        | Whole workspace (185) | Service image production graph (101)                       | Dashboard bundle (4)                |
| -------------- | --------------------- | ---------------------------------------------------------- | ----------------------------------- |
| MIT            | 157                   | 91                                                         | 4: react, react-dom, scheduler, zod |
| Apache-2.0     | 13                    | 2: @opentelemetry/api 1.9.1, temporal-spec 1.0.1           | 0                                   |
| ISC            | 7                     | 6: inherits, once, pg-int8, setprototypeof, split2, wrappy | 0                                   |
| BSD-3-Clause   | 3                     | 1: qs 6.16.1                                               | 0                                   |
| BSD-2-Clause   | 1                     | 0                                                          | 0                                   |
| Unlicense      | 1                     | 0                                                          | 0                                   |
| MIT OR CC0-1.0 | 1                     | 1: type-fest 5.10.0                                        | 0                                   |
| MPL-2.0        | 2                     | 0                                                          | 0                                   |

Notes:

- Compared with the M0 inventory, the whole workspace adds 18 MIT packages (React, Pino, Zod and their dependencies); every non-MIT package is one already listed for M0.
- The service image contains no `@x402/*` package and none of the siwe, apg-js, tweetnacl or fast-uri packages that `@x402/express` brings into the M0 spike. When M2 adds `@x402/core` and `@x402/evm` to the application, reproduce the upstream x402 NOTICE described above with any distributed bundle.
- MPL-2.0 lightningcss remains a build tool only; the dashboard bundle does not contain it.

## M7 dependency inventory (11 November 2026, regenerated 13 November 2026)

Generated with `pnpm licenses list --json` from `pnpm-lock.yaml` at `d30cfc9` (byte-identical to the release commit: `git diff d30cfc9 1ad90e6 -- pnpm-lock.yaml` is empty), after `pnpm install --offline --frozen-lockfile --ignore-scripts` (pnpm 12.14.0): `--recursive` for the whole workspace, `--prod --filter "@fulfill402/api..." --filter "@fulfill402/worker..." --filter "@fulfill402/buyer..."` for the service image, and `--prod --filter "@fulfill402/web..."` for the dashboard and replay bundles (one package). The two production-graph columns count installed package versions as the commands report them (103 and 39). The whole-workspace column counts package names (284), with the installed-version total beside it (293); the same three largest licenses count MIT 232, Apache-2.0 29 and ISC 14 versions. The inventory was generated under Node 24.19.0. No recorded run under the pinned Node 24.22.0 covers this table. An earlier version of this paragraph named `c282b94` and a re-run at `4913c11`; neither lockfile contains the axe packages the table counts, so that provenance was wrong and is withdrawn. Workspace packages `@fulfill402/*` are first-party and excluded; none appear in any graph.

| License        | Whole workspace (284 names / 293 versions) | Service image production graph (103)                                                           | Web bundles (39)                                 |
| -------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| MIT            | 226                                        | 92                                                                                             | 34                                               |
| Apache-2.0     | 27                                         | 3: @opentelemetry/api 1.9.1, @x402/core 2.28.0, temporal-spec 1.0.1                            | 2: @opentelemetry/api 1.9.1, temporal-spec 1.0.1 |
| ISC            | 13                                         | 6: inherits 2.0.4, once 1.4.0, pg-int8 1.0.1, setprototypeof 1.2.0, split2 4.2.0, wrappy 1.0.2 | 2: pg-int8 1.0.1, split2 4.2.0                   |
| BSD-3-Clause   | 4                                          | 1: qs 6.16.1                                                                                   | 0                                                |
| BSD-2-Clause   | 7                                          | 0                                                                                              | 0                                                |
| Unlicense      | 1                                          | 0                                                                                              | 0                                                |
| MIT OR CC0-1.0 | 1                                          | 1: type-fest 5.10.0                                                                            | 1: type-fest 5.10.0                              |
| MPL-2.0        | 4                                          | 0                                                                                              | 0                                                |
| Python-2.0     | 1: argparse 2.0.1                          | 0                                                                                              | 0                                                |

### Shipped packages

One row per package in the union of the service-image and web production graphs (106 installed versions of 105 names), sorted by name; "graph" is `service`, `web` or `both`.

| Package                   | Version | License        | Graph (service/web/both) |
| ------------------------- | ------- | -------------- | ------------------------ |
| `@opentelemetry/api`      | 1.9.1   | Apache-2.0     | both                     |
| `@pinojs/redact`          | 0.4.0   | MIT            | both                     |
| `@x402/core`              | 2.28.0  | Apache-2.0     | service                  |
| `accepts`                 | 2.0.0   | MIT            | service                  |
| `atomic-sleep`            | 1.0.0   | MIT            | both                     |
| `body-parser`             | 2.4.0   | MIT            | service                  |
| `bytes`                   | 3.1.2   | MIT            | service                  |
| `call-bind-apply-helpers` | 1.0.2   | MIT            | service                  |
| `call-bound`              | 1.0.4   | MIT            | service                  |
| `content-disposition`     | 2.0.1   | MIT            | service                  |
| `content-type`            | 2.1.0   | MIT            | service                  |
| `cookie`                  | 0.7.2   | MIT            | service                  |
| `cookie-signature`        | 1.2.2   | MIT            | service                  |
| `cron-parser`             | 5.10.2  | MIT            | both                     |
| `debug`                   | 4.4.3   | MIT            | service                  |
| `depd`                    | 2.0.0   | MIT            | service                  |
| `dunder-proto`            | 1.0.1   | MIT            | service                  |
| `ee-first`                | 1.1.1   | MIT            | service                  |
| `encodeurl`               | 2.0.0   | MIT            | service                  |
| `es-define-property`      | 1.0.1   | MIT            | service                  |
| `es-errors`               | 1.3.0   | MIT            | service                  |
| `es-object-atoms`         | 1.1.2   | MIT            | service                  |
| `escape-html`             | 1.0.3   | MIT            | service                  |
| `etag`                    | 1.8.1   | MIT            | service                  |
| `express`                 | 5.3.0   | MIT            | service                  |
| `finalhandler`            | 2.1.1   | MIT            | service                  |
| `forwarded`               | 0.2.0   | MIT            | service                  |
| `fresh`                   | 2.0.0   | MIT            | service                  |
| `function-bind`           | 1.1.2   | MIT            | service                  |
| `get-intrinsic`           | 1.3.0   | MIT            | service                  |
| `get-proto`               | 1.0.1   | MIT            | service                  |
| `gopd`                    | 1.2.0   | MIT            | service                  |
| `has-symbols`             | 1.1.0   | MIT            | service                  |
| `hasown`                  | 2.0.4   | MIT            | service                  |
| `http-errors`             | 2.0.1   | MIT            | service                  |
| `iconv-lite`              | 0.7.3   | MIT            | service                  |
| `inherits`                | 2.0.4   | ISC            | service                  |
| `ipaddr.js`               | 1.9.1   | MIT            | service                  |
| `is-promise`              | 4.0.0   | MIT            | service                  |
| `luxon`                   | 3.7.2   | MIT            | both                     |
| `math-intrinsics`         | 1.1.0   | MIT            | service                  |
| `media-typer`             | 1.1.1   | MIT            | service                  |
| `merge-descriptors`       | 2.0.0   | MIT            | service                  |
| `mime-db`                 | 1.54.0  | MIT            | service                  |
| `mime-types`              | 3.0.2   | MIT            | service                  |
| `ms`                      | 2.1.3   | MIT            | service                  |
| `negotiator`              | 1.1.0   | MIT            | service                  |
| `non-error`               | 0.1.0   | MIT            | both                     |
| `object-inspect`          | 1.13.4  | MIT            | service                  |
| `on-exit-leak-free`       | 2.1.2   | MIT            | both                     |
| `on-finished`             | 2.4.1   | MIT            | service                  |
| `once`                    | 1.4.0   | ISC            | service                  |
| `parseurl`                | 1.3.3   | MIT            | service                  |
| `path-to-regexp`          | 8.4.2   | MIT            | service                  |
| `pg`                      | 8.23.1  | MIT            | both                     |
| `pg-boss`                 | 12.38.0 | MIT            | both                     |
| `pg-connection-string`    | 2.14.1  | MIT            | both                     |
| `pg-int8`                 | 1.0.1   | ISC            | both                     |
| `pg-pool`                 | 3.14.0  | MIT            | both                     |
| `pg-protocol`             | 1.16.1  | MIT            | both                     |
| `pg-types`                | 2.2.0   | MIT            | both                     |
| `pgpass`                  | 1.0.5   | MIT            | both                     |
| `pino`                    | 10.4.0  | MIT            | both                     |
| `pino-abstract-transport` | 3.0.0   | MIT            | both                     |
| `pino-std-serializers`    | 7.1.0   | MIT            | both                     |
| `postgres-array`          | 2.0.0   | MIT            | both                     |
| `postgres-bytea`          | 1.0.1   | MIT            | both                     |
| `postgres-date`           | 1.0.7   | MIT            | both                     |
| `postgres-interval`       | 1.2.0   | MIT            | both                     |
| `process-warning`         | 5.1.1   | MIT            | both                     |
| `proxy-addr`              | 2.0.8   | MIT            | service                  |
| `qs`                      | 6.16.1  | BSD-3-Clause   | service                  |
| `quick-format-unescaped`  | 4.0.4   | MIT            | both                     |
| `range-parser`            | 1.3.0   | MIT            | service                  |
| `raw-body`                | 3.0.2   | MIT            | service                  |
| `react`                   | 19.3.1  | MIT            | web                      |
| `react-dom`               | 19.3.1  | MIT            | web                      |
| `real-require`            | 1.0.0   | MIT            | both                     |
| `router`                  | 2.2.0   | MIT            | service                  |
| `rrule-temporal`          | 2.2.8   | MIT            | both                     |
| `safe-stable-stringify`   | 2.5.0   | MIT            | both                     |
| `safer-buffer`            | 2.1.2   | MIT            | service                  |
| `scheduler`               | 0.28.0  | MIT            | web                      |
| `send`                    | 1.2.1   | MIT            | service                  |
| `serialize-error`         | 13.0.2  | MIT            | both                     |
| `serve-static`            | 2.2.1   | MIT            | service                  |
| `setprototypeof`          | 1.2.0   | ISC            | service                  |
| `side-channel`            | 1.1.1   | MIT            | service                  |
| `side-channel-list`       | 1.0.1   | MIT            | service                  |
| `side-channel-map`        | 1.0.1   | MIT            | service                  |
| `side-channel-weakmap`    | 1.0.2   | MIT            | service                  |
| `sonic-boom`              | 4.2.1   | MIT            | both                     |
| `split2`                  | 4.2.0   | ISC            | both                     |
| `statuses`                | 2.0.2   | MIT            | service                  |
| `tagged-tag`              | 1.0.0   | MIT            | both                     |
| `temporal-spec`           | 1.0.1   | Apache-2.0     | both                     |
| `thread-stream`           | 4.2.0   | MIT            | both                     |
| `toidentifier`            | 1.0.1   | MIT            | service                  |
| `type-fest`               | 5.10.0  | MIT OR CC0-1.0 | both                     |
| `type-is`                 | 2.1.0   | MIT            | service                  |
| `unpipe`                  | 1.0.0   | MIT            | service                  |
| `vary`                    | 1.1.2   | MIT            | service                  |
| `wrappy`                  | 1.0.2   | ISC            | service                  |
| `xtend`                   | 4.0.2   | MIT            | both                     |
| `zod`                     | 3.25.76 | MIT            | service                  |
| `zod`                     | 4.6.7   | MIT            | both                     |

Updated for v0.1.1 on 3 December 2026: `body-parser` 2.4.0 (MIT) and `fast-uri` 3.1.9 (BSD-3-Clause) replace
2.3.0 and 3.1.8; the licences are unchanged and the rest of this inventory was produced at the v0.1.0 lockfile.

Notes:

- Against M1 (185) the whole workspace now reports 284 package names and 293 installed versions; the growth is the browser proofs (M5, M6b), the release toolchain and the accessibility gate. The per-license split is the table above (MIT 226 names / 232 versions, Apache-2.0 27 / 29, ISC 13 / 14).
- The service image rises from 101 to 103: `@x402/core` 2.28.0 (Apache-2.0) and the `zod` 3.25.76 copy it brings. A `@x402` package is therefore in the service-image production graph. Its npm tarball contains `dist`, `README.md` and `package.json` only — no LICENSE and no NOTICE — so the M0 obligation above applies unchanged: any distributed bundle that includes x402 code must reproduce the upstream NOTICE, "Copyright 2026 x402 Foundation", with the Apache-2.0 grant. `@x402/evm`, `@x402/express`, `@x402/extensions` and `@x402/fetch` remain development- or spike-only and are in neither production graph.
- The web column rises from 4 to 39 because the `...` filter also resolves `@fulfill402/web`'s workspace devDependencies, `@fulfill402/db` and `@fulfill402/runtime` (added in M5 for the replay build scripts), which drag in `pg`, `pg-boss` and `pino`. The bundles are built from `@fulfill402/contracts`, `react` and `react-dom`, so the third-party code they can contain is `react` 19.3.1, `react-dom` 19.3.1, `scheduler` 0.28.0 and `zod` 4.6.7 — `pnpm licenses list --json --prod --filter "@fulfill402/web"` reports exactly those four. The other 35 web-graph rows are build-time only.
- All four MPL-2.0 entries appear in no production graph, measured 0 in both columns: `lightningcss` 1.33.0 and `lightningcss-win32-x64-msvc` 1.33.0 remain Vite build dependencies, and `@axe-core/playwright` 4.11.0 with `axe-core` 4.11.4 are test-only dependencies of the accessibility gate. No MPL-2.0 source-availability obligation attaches to either bundle. The whole workspace rose from 282 to 293 installed versions when that gate was added while the service graph stayed at 103 and the web column at 39, because the new packages are devDependencies.
- No package in any graph lacks a license field; there is no "UNKNOWN (no license field)" row.
- Nothing has been published or redistributed; regenerate this section whenever pnpm-lock.yaml changes.

## v0.1.2 dependency inventory (21 December 2026)

Generated with `pnpm licenses list --json` from `pnpm-lock.yaml` on the v0.1.2 security branch, after
`pnpm install --frozen-lockfile --ignore-scripts` under the pinned toolchain (Node 24.22.0, pnpm 12.14.0):
`--recursive` for the whole workspace, `--prod --filter "@fulfill402/api..." --filter "@fulfill402/worker..."`
`--filter "@fulfill402/buyer..."` for the service image, and `--prod --filter "@fulfill402/web..."` for the
dashboard and replay bundles. The two production-graph columns count installed package versions as the
commands report them (102 and 39). The whole-workspace column counts the 287 reported entries (286 distinct
package names) with the installed-version total beside it (297). Workspace packages `@fulfill402/*` are
first-party and excluded; none appear in any graph. This is the same command shape the M7 section records,
run at the bumped lockfile; the earlier sections remain the record of the lockfile that was current when
they were written.

| License        | Whole workspace (287 entries / 297 versions)                     | Service image production graph (102)                                                           | Web bundles (39)                                 |
| -------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| MIT            | 227 entries / 234 versions                                       | 91                                                                                             | 34                                               |
| Apache-2.0     | 27 / 30                                                          | 3: @opentelemetry/api 1.9.1, @x402/core 2.34.0, temporal-spec 1.0.1                            | 2: @opentelemetry/api 1.9.1, temporal-spec 1.0.1 |
| ISC            | 13 / 13                                                          | 6: inherits 2.0.4, once 1.4.0, pg-int8 1.0.1, setprototypeof 1.2.0, split2 4.2.0, wrappy 1.0.2 | 2: pg-int8 1.0.1, split2 4.2.0                   |
| BSD-3-Clause   | 4 / 4                                                            | 1: qs 6.16.1                                                                                   | 0                                                |
| BSD-2-Clause   | 7 / 7                                                            | 0                                                                                              | 0                                                |
| BlueOak-1.0.0  | 2 / 2 (minimatch 11.0.18, @isaacs/nonrecursive-glob-match 1.1.9) | 0                                                                                              | 0                                                |
| Unlicense      | 1 / 1                                                            | 0                                                                                              | 0                                                |
| MIT OR CC0-1.0 | 1 / 1                                                            | 1: type-fest 5.10.0                                                                            | 1: type-fest 5.10.0                              |
| MPL-2.0        | 4 / 4                                                            | 0                                                                                              | 0                                                |
| Python-2.0     | 1: argparse 2.0.1                                                | 0                                                                                              | 0                                                |

### Shipped packages

One row per package in the union of the service-image and web production graphs (105 installed versions of
105 names), sorted by name; "graph" is `service`, `web` or `both`.

| Package                   | Version | License        | Graph (service/web/both) |
| ------------------------- | ------- | -------------- | ------------------------ |
| `@opentelemetry/api`      | 1.9.1   | Apache-2.0     | both                     |
| `@pinojs/redact`          | 0.4.0   | MIT            | both                     |
| `@x402/core`              | 2.34.0  | Apache-2.0     | service                  |
| `accepts`                 | 2.0.0   | MIT            | service                  |
| `atomic-sleep`            | 1.0.0   | MIT            | both                     |
| `body-parser`             | 2.4.0   | MIT            | service                  |
| `bytes`                   | 3.1.2   | MIT            | service                  |
| `call-bind-apply-helpers` | 1.0.2   | MIT            | service                  |
| `call-bound`              | 1.0.4   | MIT            | service                  |
| `content-disposition`     | 2.0.1   | MIT            | service                  |
| `content-type`            | 2.1.0   | MIT            | service                  |
| `cookie`                  | 0.7.2   | MIT            | service                  |
| `cookie-signature`        | 1.2.2   | MIT            | service                  |
| `cron-parser`             | 5.10.7  | MIT            | both                     |
| `debug`                   | 4.4.3   | MIT            | service                  |
| `depd`                    | 2.0.0   | MIT            | service                  |
| `dunder-proto`            | 1.0.1   | MIT            | service                  |
| `ee-first`                | 1.1.1   | MIT            | service                  |
| `encodeurl`               | 2.0.0   | MIT            | service                  |
| `es-define-property`      | 1.0.1   | MIT            | service                  |
| `es-errors`               | 1.3.0   | MIT            | service                  |
| `es-object-atoms`         | 1.1.2   | MIT            | service                  |
| `escape-html`             | 1.0.3   | MIT            | service                  |
| `etag`                    | 1.8.1   | MIT            | service                  |
| `express`                 | 5.3.0   | MIT            | service                  |
| `finalhandler`            | 2.1.1   | MIT            | service                  |
| `forwarded`               | 0.2.0   | MIT            | service                  |
| `fresh`                   | 2.0.0   | MIT            | service                  |
| `function-bind`           | 1.1.2   | MIT            | service                  |
| `get-intrinsic`           | 1.3.0   | MIT            | service                  |
| `get-proto`               | 1.0.1   | MIT            | service                  |
| `gopd`                    | 1.2.0   | MIT            | service                  |
| `has-symbols`             | 1.1.0   | MIT            | service                  |
| `hasown`                  | 2.0.4   | MIT            | service                  |
| `http-errors`             | 2.0.1   | MIT            | service                  |
| `iconv-lite`              | 0.7.3   | MIT            | service                  |
| `inherits`                | 2.0.4   | ISC            | service                  |
| `ipaddr.js`               | 1.9.1   | MIT            | service                  |
| `is-promise`              | 4.0.0   | MIT            | service                  |
| `luxon`                   | 3.7.2   | MIT            | both                     |
| `math-intrinsics`         | 1.1.0   | MIT            | service                  |
| `media-typer`             | 1.1.1   | MIT            | service                  |
| `merge-descriptors`       | 2.0.0   | MIT            | service                  |
| `mime-db`                 | 1.54.0  | MIT            | service                  |
| `mime-types`              | 3.0.2   | MIT            | service                  |
| `ms`                      | 2.1.3   | MIT            | service                  |
| `negotiator`              | 1.1.0   | MIT            | service                  |
| `non-error`               | 0.1.0   | MIT            | both                     |
| `object-inspect`          | 1.13.4  | MIT            | service                  |
| `on-exit-leak-free`       | 2.1.2   | MIT            | both                     |
| `on-finished`             | 2.4.1   | MIT            | service                  |
| `once`                    | 1.4.0   | ISC            | service                  |
| `parseurl`                | 1.3.3   | MIT            | service                  |
| `path-to-regexp`          | 8.4.2   | MIT            | service                  |
| `pg`                      | 8.23.1  | MIT            | both                     |
| `pg-boss`                 | 12.43.0 | MIT            | both                     |
| `pg-connection-string`    | 2.14.1  | MIT            | both                     |
| `pg-int8`                 | 1.0.1   | ISC            | both                     |
| `pg-pool`                 | 3.14.0  | MIT            | both                     |
| `pg-protocol`             | 1.16.1  | MIT            | both                     |
| `pg-types`                | 2.2.0   | MIT            | both                     |
| `pgpass`                  | 1.0.5   | MIT            | both                     |
| `pino`                    | 10.4.0  | MIT            | both                     |
| `pino-abstract-transport` | 3.0.0   | MIT            | both                     |
| `pino-std-serializers`    | 7.1.0   | MIT            | both                     |
| `postgres-array`          | 2.0.0   | MIT            | both                     |
| `postgres-bytea`          | 1.0.1   | MIT            | both                     |
| `postgres-date`           | 1.0.7   | MIT            | both                     |
| `postgres-interval`       | 1.2.0   | MIT            | both                     |
| `process-warning`         | 5.1.1   | MIT            | both                     |
| `proxy-addr`              | 2.0.8   | MIT            | service                  |
| `qs`                      | 6.16.1  | BSD-3-Clause   | service                  |
| `quick-format-unescaped`  | 4.0.4   | MIT            | both                     |
| `range-parser`            | 1.3.0   | MIT            | service                  |
| `raw-body`                | 3.0.2   | MIT            | service                  |
| `react`                   | 19.3.1  | MIT            | web                      |
| `react-dom`               | 19.3.1  | MIT            | web                      |
| `real-require`            | 1.0.0   | MIT            | both                     |
| `router`                  | 2.2.0   | MIT            | service                  |
| `rrule-temporal`          | 2.3.2   | MIT            | both                     |
| `safe-stable-stringify`   | 2.5.0   | MIT            | both                     |
| `safer-buffer`            | 2.1.2   | MIT            | service                  |
| `scheduler`               | 0.28.0  | MIT            | web                      |
| `send`                    | 1.2.1   | MIT            | service                  |
| `serialize-error`         | 13.1.0  | MIT            | both                     |
| `serve-static`            | 2.2.1   | MIT            | service                  |
| `setprototypeof`          | 1.2.0   | ISC            | service                  |
| `side-channel`            | 1.1.1   | MIT            | service                  |
| `side-channel-list`       | 1.0.1   | MIT            | service                  |
| `side-channel-map`        | 1.0.1   | MIT            | service                  |
| `side-channel-weakmap`    | 1.0.2   | MIT            | service                  |
| `sonic-boom`              | 4.2.1   | MIT            | both                     |
| `split2`                  | 4.2.0   | ISC            | both                     |
| `statuses`                | 2.0.2   | MIT            | service                  |
| `tagged-tag`              | 1.0.0   | MIT            | both                     |
| `temporal-spec`           | 1.0.1   | Apache-2.0     | both                     |
| `thread-stream`           | 4.2.0   | MIT            | both                     |
| `toidentifier`            | 1.0.1   | MIT            | service                  |
| `type-fest`               | 5.10.0  | MIT OR CC0-1.0 | both                     |
| `type-is`                 | 2.1.0   | MIT            | service                  |
| `unpipe`                  | 1.0.0   | MIT            | service                  |
| `vary`                    | 1.1.2   | MIT            | service                  |
| `wrappy`                  | 1.0.2   | ISC            | service                  |
| `xtend`                   | 4.0.2   | MIT            | both                     |
| `zod`                     | 4.6.7   | MIT            | both                     |

Notes:

- The service image drops from 103 to 102 versions: `@x402/core` 2.34.0 declares `zod ^4.6.6`, so the
  `zod` 3.25.76 copy that the M7 section records is no longer installed and one `zod` 4.6.7 row now serves
  both graphs. The shipped table keeps 105 rows; the M7 table had 106 because it carried both `zod` rows.
- The whole workspace rises from 284 entries / 294 versions to 287 / 297. The new BlueOak-1.0.0 row is
  `minimatch` 11.0.18 and `@isaacs/nonrecursive-glob-match` 1.1.9, both development-only through
  `typescript-eslint` 8.76.0 and `eslint` 9.39.1; no production graph contains them. `minimatch` 3.1.5
  (ISC, inside the 3.1.5 entry) remains in the workspace as before.
- `@x402/core` is still the only `@x402` package in a production graph and its Apache-2.0 NOTICE obligation
  is unchanged from M0; the M0 note above still applies verbatim. The other `@x402/*` packages remain
  spike- or development-only.
- MPL-2.0 stays at 4 workspace versions, none in a production graph: `lightningcss` and its win32 binary
  remain Vite build dependencies, and `@axe-core/playwright` 4.14.1 with `axe-core` 4.14.1 remain the
  accessibility gate's test-only dependencies.
- No package in any graph lacks a license field; there is no "UNKNOWN (no license field)" row.
- Nothing has been published or redistributed; regenerate this section whenever pnpm-lock.yaml changes.
