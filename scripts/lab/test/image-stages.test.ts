import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { REPO_ROOT } from "../lib/paths.ts";
import {
  buildContext,
  composeNodeCommands,
  dockerignoreMatcher,
  NON_PNPM_RUN_COMMANDS,
  parseDockerfile,
  rehearseStages,
  type RehearsedStage,
} from "./support/image-stages.ts";

/**
 * Rehearses the image's stages outside Docker (see support/image-stages.ts): a stage that forgets a
 * file it needs fails here the way `docker build` fails. Passing this is not evidence that the
 * image builds or that Compose starts it.
 *
 * The stages are rehearsed only where the host matches the image (Linux, macOS): the image is
 * Linux, and on Windows pnpm links packages with junctions that a copy cannot reproduce faithfully.
 */
const stages = parseDockerfile(readFileSync(join(REPO_ROOT, "Dockerfile"), "utf8"));
const rehearsable = process.platform !== "win32";

describe("image build context", () => {
  it("models .dockerignore the way Docker matches it", () => {
    const ignored = dockerignoreMatcher(".*\n**/node_modules\nscripts/lab/*.ts\ndocs\n");
    expect(ignored(".local/lab/secrets/db_runtime_password")).toBe(true);
    expect(ignored(".git/config")).toBe(true);
    expect(ignored("apps/web/node_modules/vite/package.json")).toBe(true);
    expect(ignored("scripts/lab/init.ts")).toBe(true);
    expect(ignored("scripts/lab/package.json")).toBe(false);
    expect(ignored("docs/M1_STATUS.md")).toBe(true);
    expect(ignored("apps/web/src/App.tsx")).toBe(false);
    expect(ignored("tsconfig.base.json")).toBe(false);
    expect(() => dockerignoreMatcher("!keep")).toThrow();
  });

  it("excludes secret-shaped files that Git ignores but a build would still send", () => {
    const ignored = dockerignoreMatcher(readFileSync(join(REPO_ROOT, ".dockerignore"), "utf8"));
    for (const path of [
      ".env",
      "apps/api/.env.local",
      ".local/lab/compose.env",
      "apps/api/src/dev.key",
      "fixtures/local.pem",
      "a/b.p12",
      "c.pfx",
      "local.sqlite",
      "local.sqlite-wal",
      "run.trace.raw.json",
    ]) {
      expect(ignored(path), path).toBe(true);
    }
    for (const path of [
      "tsconfig.base.json",
      "fixtures/synthetic-sales-v1.csv",
      "packages/db/migrations/0001_foundation.sql",
      "apps/web/index.html",
    ]) {
      expect(ignored(path), path).toBe(false);
    }
  });

  it("runs the runtime stage as node, with the buyer state directory created for node first", () => {
    const text = readFileSync(join(REPO_ROOT, "Dockerfile"), "utf8").replace(/\r/g, "");
    const runtime = stages.find((stage) => stage.name === "runtime")!;
    expect(runtime.steps.some((step) => step.kind === "run" && step.command === NON_PNPM_RUN_COMMANDS[1])).toBe(true);
    const created = text.indexOf(NON_PNPM_RUN_COMMANDS[1]!);
    const user = text.search(/^USER node$/m);
    expect(created).toBeGreaterThan(text.indexOf("AS runtime"));
    expect(user).toBeGreaterThan(created);
  });

  it("keeps credentials, local state and history out of the build context", () => {
    const context = [...buildContext(REPO_ROOT)];
    expect(
      context.some((path) => path.startsWith(".local/") || path.startsWith(".git/") || path.includes("node_modules/")),
    ).toBe(false);
    expect(context).toContain("tsconfig.base.json");
    expect(context).toContain("fixtures/synthetic-sales-v1.csv");
    expect(stages.map((stage) => stage.name)).toEqual(["base", "manifests", "build", "prod-deps", "runtime"]);
  });
});

describe.skipIf(!rehearsable)("image stage rehearsal", () => {
  let workspace = "";
  let rehearsed: Map<string, RehearsedStage>;

  beforeAll(async () => {
    workspace = mkdtempSync(join(tmpdir(), "f402-image-stages-"));
    rehearsed = await rehearseStages(REPO_ROOT, workspace, stages, ["build", "prod-deps", "runtime"]);
  }, 300_000);

  afterAll(() => {
    if (workspace) rmSync(workspace, { recursive: true, force: true });
  });

  it("builds the dashboard in the build stage with only that stage's files", () => {
    const build = rehearsed.get("build")!.dir;
    expect(existsSync(join(build, "tsconfig.base.json"))).toBe(true);
    const assets = readdirSync(join(build, "apps/web/dist/assets"));
    const bundle = assets
      .filter((name) => name.endsWith(".js"))
      .map((name) => readFileSync(join(build, "apps/web/dist/assets", name), "utf8"))
      .join("");
    expect(bundle).toContain("SIMULATED PAYMENTS");
  });

  it("installs only service production dependencies in prod-deps", () => {
    const store = readdirSync(join(rehearsed.get("prod-deps")!.dir, "node_modules/.pnpm"));
    expect(
      store.filter((name) => /^(vite@|typescript@|vitest@|react@|react-dom@)/.test(name.replace(/\+/g, "/"))),
    ).toEqual([]);
    const pinned = JSON.parse(readFileSync(join(REPO_ROOT, "packages/payments/package.json"), "utf8")) as {
      dependencies: Record<string, string>;
    };
    const core = pinned.dependencies["@x402/core"];
    expect(core).toMatch(/^2\.\d+\.\d+$/);
    expect(store.some((name) => name.startsWith(`@x402+core@${core}`))).toBe(true);
    expect(store.some((name) => name.startsWith("@x402+evm@"))).toBe(false);
    expect(store.some((name) => name.startsWith("pg-boss@"))).toBe(true);
  });

  it("gives every compose command and health check its entrypoint, dependencies, dashboard, fixture and migrations", () => {
    const runtime = rehearsed.get("runtime")!.dir;
    const commands = composeNodeCommands(readFileSync(join(REPO_ROOT, "compose.yaml"), "utf8"));
    const scripts = [...new Set(commands.map((argv) => argv[1]!).filter((arg) => arg.endsWith(".ts")))];
    expect(scripts.sort()).toEqual([
      "apps/api/src/main.ts",
      "apps/buyer/src/main.ts",
      "apps/worker/src/healthcheck.ts",
      "apps/worker/src/main.ts",
      "packages/db/src/cli/migrate.ts",
    ]);
    for (const script of scripts) {
      expect(existsSync(join(runtime, script)), script).toBe(true);
      // With no configuration every entrypoint must load its whole module graph and then refuse
      // with a configuration error, never fail to resolve a module.
      const result = spawnSync(
        process.execPath,
        [script, ...(script.endsWith("buyer/src/main.ts") ? ["status"] : [])],
        {
          cwd: runtime,
          env: { PATH: process.env["PATH"] ?? "" },
          encoding: "utf8",
          timeout: 30_000,
        },
      );
      const output = `${result.stdout}${result.stderr}`;
      expect(output, script).not.toMatch(/ERR_MODULE_NOT_FOUND|Cannot find (module|package)|ERR_UNSUPPORTED/);
      expect(result.status, script).toBe(1);
      expect(output, script).toMatch(/invalid_config|worker not healthy/);
    }
    const probe = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        [
          `const m = await import(${JSON.stringify(pathToFileURL(join(runtime, "packages/runtime/src/index.ts")).href)});`,
          `const db = await import(${JSON.stringify(pathToFileURL(join(runtime, "packages/db/src/index.ts")).href)});`,
          "m.loadDatasetFixture();",
          "console.log(JSON.stringify({ dist: m.DEFAULT_WEB_DIST_DIR, migrations: db.loadMigrations().map(item => item.version) }));",
        ].join(" "),
      ],
      { cwd: runtime, encoding: "utf8" },
    );
    expect(probe.status, probe.stderr).toBe(0);
    // Files read at runtime by path: the dashboard, the fixture (loaded above) and every migration.
    const found = JSON.parse(probe.stdout) as { dist: string; migrations: number[] };
    expect(found.dist).toBe(join(runtime, "apps/web/dist"));
    expect(existsSync(join(found.dist, "index.html"))).toBe(true);
    const repoMigrations = readdirSync(join(REPO_ROOT, "packages/db/migrations")).filter((name) =>
      name.endsWith(".sql"),
    );
    expect(found.migrations).toHaveLength(repoMigrations.length);
    expect(found.migrations.length).toBeGreaterThan(0);
  });
});
