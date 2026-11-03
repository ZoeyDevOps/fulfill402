import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buyerCliArgs, composeBase, composeEnv, downArgs, stopBuyerDaemonArgs, upArgs } from "../lib/compose.ts";
import { labPaths, REPO_ROOT } from "../lib/paths.ts";
import { runFixed } from "../lib/run.ts";

const INIT = fileURLToPath(new URL("../init.ts", import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "f402-compose-"));
const paths = labPaths({ F402_LOCAL_DIR: scratch });
const dockerCli = spawnSync("docker", ["compose", "version", "--short"], { encoding: "utf8" }).status === 0;

beforeAll(async () => {
  const child = spawn(process.execPath, [INIT], { env: { PATH: process.env["PATH"] ?? "", F402_LOCAL_DIR: scratch }, stdio: "ignore" });
  await new Promise(resolve => child.on("close", resolve));
});

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe("Compose wrapper arguments", () => {
  it("are fixed argument vectors that never remove volumes", () => {
    const base = composeBase(paths);
    expect(base).toEqual(["compose", "--project-name", "fulfill402", "--project-directory", REPO_ROOT, "--file", join(REPO_ROOT, "compose.yaml"), "--env-file", paths.composeEnv]);
    expect(upArgs(paths, { headless: false, waitTimeoutSeconds: 300 }).slice(base.length)).toEqual(["--profile", "buyer-daemon", "up", "--build", "--detach", "--wait", "--wait-timeout", "300", "api", "worker", "buyer"]);
    const headless = upArgs(paths, { headless: true, waitTimeoutSeconds: 300 });
    expect(headless).not.toContain("buyer-daemon");
    expect(headless.slice(-2)).toEqual(["api", "worker"]);
    expect(downArgs(paths).slice(base.length)).toEqual(["--profile", "buyer-daemon", "--profile", "buyer-cli", "down", "--remove-orphans"]);
    expect(stopBuyerDaemonArgs(paths).slice(-4)).toEqual(["rm", "--stop", "--force", "buyer"]);
    expect(buyerCliArgs(paths, "purchase").slice(-5)).toEqual(["run", "--rm", "--no-deps", "buyer-cli", "purchase"]);
    for (const args of [upArgs(paths, { headless: false, waitTimeoutSeconds: 1 }), downArgs(paths), stopBuyerDaemonArgs(paths)]) {
      expect(args.some(arg => ["-v", "--volumes", "--rmi"].includes(arg))).toBe(false);
    }
    expect(composeEnv(paths, {})).toEqual({ F402_LOCAL_DIR: scratch });
  });

  it("run programs without a shell, so metacharacters stay literal", async () => {
    const marker = join(scratch, "should-not-exist");
    const result = await runFixed(process.execPath, ["-e", "console.log(process.argv.slice(1).join('|'))", `$(touch ${marker})`, "a;b", "&&"]);
    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toBe(`$(touch ${marker})|a;b|&&`);
    expect(spawnSync(process.execPath, ["-e", `process.exit(require('fs').existsSync(${JSON.stringify(marker)}) ? 1 : 0)`]).status).toBe(0);
    expect((await runFixed("definitely-not-a-real-program-f402", [])).failure).toBe("not_found");
  });

  it("refuses volume removal in lab:down before calling Docker", async () => {
    const child = spawn(process.execPath, [fileURLToPath(new URL("../down.ts", import.meta.url)), "-v"], { env: { PATH: "", F402_LOCAL_DIR: scratch }, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stderr.on("data", chunk => (output += chunk));
    expect(await new Promise(resolve => child.on("close", resolve))).toBe(2);
    expect(output).toContain("never removes volumes");
  });
});

// Static inspection of the resolved Compose model; needs only the Docker CLI with its Compose
// plugin, not a running daemon. It does not show that the stack starts.
describe.skipIf(!dockerCli)("resolved compose.yaml (static, no daemon)", () => {
  interface Service {
    image?: string;
    ports?: { host_ip?: string; published?: string; target?: number }[];
    volumes?: { type: string; source?: string; target: string }[];
    privileged?: boolean;
    cap_drop?: string[];
    read_only?: boolean;
    user?: string;
    profiles?: string[];
    network_mode?: string;
    pid?: string;
    secrets?: { source: string }[];
    environment?: Record<string, string>;
  }
  let model: { services: Record<string, Service>; secrets: Record<string, { file: string }>; volumes: Record<string, unknown> };

  beforeAll(() => {
    const result = spawnSync("docker", [...composeBase(paths), "--profile", "buyer-daemon", "--profile", "buyer-cli", "config", "--format", "json"], {
      env: { ...process.env, ...composeEnv(paths) },
      encoding: "utf8",
    });
    expect(result.status).toBe(0);
    model = JSON.parse(result.stdout);
  });

  it("publishes only the API, only on loopback, and never PostgreSQL", () => {
    const published = Object.entries(model.services).filter(([, service]) => (service.ports ?? []).length > 0);
    expect(published.map(([name]) => name)).toEqual(["api"]);
    expect(model.services["api"]!.ports).toEqual([expect.objectContaining({ host_ip: "127.0.0.1", published: "3402", target: 3000 })]);
    expect(model.services["postgres"]!.ports ?? []).toEqual([]);
  });

  it("has no Docker socket, privileged service, host namespaces or root application user", () => {
    for (const [name, service] of Object.entries(model.services)) {
      expect(service.privileged ?? false, name).toBe(false);
      expect(service.network_mode, name).toBeUndefined();
      expect(service.pid, name).toBeUndefined();
      for (const volume of service.volumes ?? []) {
        expect(volume.type, `${name} ${volume.target}`).toBe("volume");
        expect(volume.source ?? "", name).not.toMatch(/docker\.sock/);
      }
      if (name !== "postgres") {
        expect(service.user, name).toBe("node");
        expect(service.read_only, name).toBe(true);
        expect(service.cap_drop, name).toEqual(["ALL"]);
      }
    }
  });

  it("pins images, keeps state in named volumes and gives each service only its secrets", () => {
    expect(model.services["postgres"]!.image).toBe("postgres:17.11@sha256:2d2b8998d31037bf721cfdf764d76ba74171b4fab3431b7f72c27c56ddbdf9e3");
    expect(Object.keys(model.volumes).sort()).toEqual(["buyer-state", "pgdata"]);
    const secretsOf = (name: string) => (model.services[name]!.secrets ?? []).map(secret => secret.source).sort();
    expect(secretsOf("postgres")).toEqual(["postgres_superuser_password"]);
    expect(secretsOf("migrate")).toEqual(["db_migrator_password", "db_runtime_password", "postgres_superuser_password"]);
    // The API checks the buyer's bearer credential and the operator bootstrap code; the buyer holds its own credential only.
    expect(secretsOf("api")).toEqual(["buyer_api_token", "db_runtime_password", "operator_bootstrap_code"]);
    expect(secretsOf("worker")).toEqual(["db_runtime_password"]);
    expect(secretsOf("buyer")).toEqual(["buyer_api_token"]);
    expect(secretsOf("buyer-cli")).toEqual(["buyer_api_token"]);
    // Compose reports normalized paths (forward slashes on Windows), so compare resolved paths.
    const secretRoot = resolve(scratch, "lab", "secrets");
    for (const secret of Object.values(model.secrets)) {
      const inside = relative(secretRoot, resolve(secret.file));
      expect(inside !== "" && !inside.startsWith("..") && !isAbsolute(inside), secret.file).toBe(true);
    }
    expect(model.services["buyer"]!.profiles).toEqual(["buyer-daemon"]);
    expect(model.services["buyer-cli"]!.profiles).toEqual(["buyer-cli"]);
  });

  it("puts no credential value in the environment of any service", () => {
    const values = ["postgres_superuser_password", "db_migrator_password", "db_runtime_password", "buyer_api_token", "operator_bootstrap_code"].map(name =>
      readFileSync(join(scratch, "lab", "secrets", name), "utf8").trim(),
    );
    const environments = JSON.stringify(Object.values(model.services).map(service => service.environment ?? {}));
    for (const value of values) expect(environments).not.toContain(value);
    expect(environments).not.toMatch(/PRIVATE_KEY|MNEMONIC|VITE_/);
    for (const service of Object.values(model.services)) expect(service.environment?.["PAYMENTS_MODE"] ?? "simulated").toBe("simulated");
  });
});
