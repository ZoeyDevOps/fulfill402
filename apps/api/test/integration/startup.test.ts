import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { healthResponseSchema } from "@fulfill402/contracts";
import { createEvidenceLog } from "@fulfill402/contracts/evidence";
import { connectClient, createPool, createRun, provisionDatabase, readEvents } from "@fulfill402/db";
import { createMigratedTestDatabase, createTestDatabase, dropAll, testAdminInfo, type TestDatabase } from "@fulfill402/db/testing";
import { DEFAULT_WEB_DIST_DIR } from "@fulfill402/runtime";
import { GRACEFUL_STOP, secretFiles, startService, type ServiceProcess } from "@fulfill402/runtime/testing";

const MAIN = fileURLToPath(new URL("../../src/main.ts", import.meta.url));
const FIXTURE_HASH = "48f6aad2f7b4249d827d3611281c2cfe6ec89b8e71a01b48f6cebd95472abc83";
const evidence = createEvidenceLog("api-startup");
const databases: TestDatabase[] = [];
const running: ServiceProcess[] = [];
let db: TestDatabase;
let secrets: ReturnType<typeof secretFiles>;

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

function apiEnv(target: TestDatabase, port: number, overrides: Record<string, string> = {}): Record<string, string> {
  return {
    DB_HOST: target.runtime.host,
    DB_PORT: String(target.runtime.port),
    DB_NAME: target.database,
    DB_USER: target.runtime.user,
    DB_PASSWORD_FILE: secrets.path(`${target.database}_runtime`),
    API_HOST: "127.0.0.1",
    API_PORT: String(port),
    API_PUBLIC_ORIGIN: `http://127.0.0.1:${port}`,
    BUYER_API_TOKEN_FILE: secrets.path("buyer_token"),
    OPERATOR_BOOTSTRAP_CODE_FILE: secrets.path("operator_code"),
    LOG_LEVEL: "info",
    ...overrides,
  };
}

function start(env: Record<string, string>): ServiceProcess {
  const service = startService(MAIN, env);
  running.push(service);
  return service;
}

async function refusal(env: Record<string, string>): Promise<{ code: number | null; reason: unknown; output: string }> {
  const service = start(env);
  const exit = await service.exited;
  const failure = service.logs().find(line => line["event"] === "startup_failed");
  return { code: exit.code, reason: failure?.["code"], output: service.output() };
}

beforeAll(async () => {
  if (!existsSync(join(DEFAULT_WEB_DIST_DIR, "index.html"))) throw new Error("build the dashboard first: pnpm build");
  db = await createMigratedTestDatabase();
  databases.push(db);
  secrets = secretFiles({
    [`${db.database}_runtime`]: db.runtime.password,
    [`${db.database}_migrator`]: db.migrator.password,
    wrong_password: "0123456789abcdef0123456789abcdef",
    buyer_token: `f402_buyer_${"3a".repeat(32)}`,
    operator_code: "4b".repeat(16),
  });
});

afterAll(async () => {
  evidence.flush();
  await Promise.all(running.map(service => service.stop("SIGKILL")));
  secrets?.remove();
  await dropAll(databases);
});

describe("API process", () => {
  it("starts only after the checks, then serves health and the built dashboard", async () => {
    const port = await freePort();
    const api = start(apiEnv(db, port));
    const ready = await api.waitForEvent("api_ready");
    expect(ready).toMatchObject({ paymentMode: "simulated", schemaVersion: 3, purchases: "simulated_admission", host: "127.0.0.1" });

    const response = await fetch(`http://127.0.0.1:${port}/api/health`);
    expect(response.status).toBe(200);
    const health = healthResponseSchema.parse(await response.json());
    expect(health).toMatchObject({ status: "ready", database: "ok", paymentsLabel: "SIMULATED PAYMENTS", schema: { version: 3, queue: "compatible" } });

    const shell = await (await fetch(`http://127.0.0.1:${port}/`)).text();
    const script = /src="(\/assets\/[^"]+\.js)"/.exec(shell)?.[1];
    expect(script).toBeDefined();
    const bundle = await (await fetch(`http://127.0.0.1:${port}${script}`)).text();
    expect(bundle).toContain("SIMULATED PAYMENTS");
    expect(bundle).toContain("settlement reconciliation and authenticated result reads");
    const built = readFileSync(join(DEFAULT_WEB_DIST_DIR, script!.slice(1)), "utf8");
    expect(bundle).toBe(built);

    expect(api.output()).not.toContain(db.runtime.password);
    const stopped = await api.stop();
    if (GRACEFUL_STOP) expect(stopped.code).toBe(0);
    evidence.record("ready", { healthStatus: 200, schemaVersion: 3, builtUiServed: true, labelInBundle: true, connectionValuesInLogs: false, cleanShutdown: GRACEFUL_STOP });
  });

  it("keeps runs and events across a restart against the same database", async () => {
    const pool = createPool(db.runtime, { applicationName: "test-restart", max: 2 });
    const { runId } = await createRun(pool, { paymentMode: "simulated", fixtureHash: FIXTURE_HASH });
    const port = await freePort();
    const first = start(apiEnv(db, port));
    await first.waitForEvent("api_ready");
    const firstStopped = await first.stop();
    if (GRACEFUL_STOP) expect(firstStopped.code).toBe(0);
    const second = start(apiEnv(db, port));
    await second.waitForEvent("api_ready");
    expect((await fetch(`http://127.0.0.1:${port}/api/health`)).status).toBe(200);
    const page = await readEvents(pool, runId, 0);
    expect(page.events.map(event => event.eventType)).toEqual(["run.started"]);
    const secondStopped = await second.stop();
    if (GRACEFUL_STOP) expect(secondStopped.code).toBe(0);
    await pool.end();
    evidence.record("restart_retains_state", { runRetained: true, eventsRetained: page.events.length, readyAfterRestart: true });
  });

  it("refuses unsupported or unsafe configuration without echoing values", async () => {
    const port = await freePort();
    const mainnet = await refusal(apiEnv(db, port, { PAYMENTS_MODE: "base-mainnet" }));
    expect(mainnet).toMatchObject({ code: 1, reason: "unsupported_profile" });
    expect(mainnet.output).not.toContain("base-mainnet");

    const sepolia = await refusal(apiEnv(db, port, { PAYMENTS_MODE: "base-sepolia" }));
    expect(sepolia).toMatchObject({ code: 1, reason: "unsupported_profile" });

    const key = `0x${"7c".repeat(32)}`;
    const signer = await refusal(apiEnv(db, port, { BUYER_PRIVATE_KEY: key }));
    expect(signer).toMatchObject({ code: 1, reason: "signer_not_allowed" });
    expect(signer.output).not.toContain(key);

    const facilitator = await refusal(apiEnv(db, port, { TESTNET_FACILITATOR_URL: "https://facilitator.invalid/secret-path" }));
    expect(facilitator).toMatchObject({ code: 1, reason: "unsupported_profile" });
    expect(facilitator.output).not.toContain("secret-path");

    const wrongPassword = await refusal(apiEnv(db, port, { DB_PASSWORD_FILE: secrets.path("wrong_password") }));
    expect(wrongPassword.code).toBe(1);
    expect(wrongPassword.output).not.toContain("0123456789abcdef0123456789abcdef");

    const missingSecret = await refusal(apiEnv(db, port, { DB_PASSWORD_FILE: "/nonexistent/secret" }));
    expect(missingSecret).toMatchObject({ code: 1, reason: "secret_file_unreadable" });
    evidence.record("config_refusals", {
      mainnet: String(mainnet.reason),
      baseSepoliaInM1: String(sepolia.reason),
      signer: String(signer.reason),
      realFacilitatorInSimulated: String(facilitator.reason),
      wrongDbLogin: "exit_1",
      unreadableDbFile: String(missingSecret.reason),
      valuesEchoed: false,
    });
  });

  it("refuses an unmigrated database and the migration role's credentials", async () => {
    const fresh = await createTestDatabase();
    databases.push(fresh);
    const admin = await connectClient(fresh.admin, "test-provision");
    await provisionDatabase(admin, { database: fresh.database, migrator: fresh.migrator, runtime: fresh.runtime });
    await admin.end();
    const freshSecrets = secretFiles({ runtime: fresh.runtime.password });
    const port = await freePort();
    const unmigrated = await refusal({ ...apiEnv(fresh, port), DB_PASSWORD_FILE: freshSecrets.path("runtime") });
    freshSecrets.remove();
    expect(unmigrated).toMatchObject({ code: 1, reason: "schema_not_migrated" });

    const asMigrator = await refusal(
      apiEnv(db, port, { DB_USER: db.migrator.user, DB_PASSWORD_FILE: secrets.path(`${db.database}_migrator`) }),
    );
    expect(asMigrator).toMatchObject({ code: 1, reason: "runtime_role_too_privileged" });
    evidence.record("schema_refusals", { unmigrated: String(unmigrated.reason), migrationRole: String(asMigrator.reason) });
  });

  it("reports the database as unreachable instead of ready when it disappears", async () => {
    const victim = await createMigratedTestDatabase();
    databases.push(victim);
    const victimSecrets = secretFiles({ runtime: victim.runtime.password });
    const port = await freePort();
    const api = start({ ...apiEnv(victim, port), DB_PASSWORD_FILE: victimSecrets.path("runtime") });
    await api.waitForEvent("api_ready");
    // Refuse new connections, then end the API's existing ones (a role may end its own backends).
    const self = new pg.Client(victim.runtime);
    self.on("error", () => undefined);
    await self.connect();
    const admin = new pg.Client(testAdminInfo());
    await admin.connect();
    await admin.query(`ALTER DATABASE ${victim.database} WITH ALLOW_CONNECTIONS false`);
    await admin.end();
    const { rows } = await self.query<{ ended: boolean }>(
      "SELECT pg_terminate_backend(pid) AS ended FROM pg_stat_activity WHERE datname = current_database() AND usename = current_user AND pid <> pg_backend_pid()",
    );
    await self.end();
    expect(rows.length).toBeGreaterThan(0);
    const response = await fetch(`http://127.0.0.1:${port}/api/health`);
    expect(response.status).toBe(503);
    expect(healthResponseSchema.parse(await response.json())).toMatchObject({ status: "unavailable", database: "unreachable" });
    expect(api.child.exitCode).toBeNull();
    await api.stop();
    victimSecrets.remove();
    evidence.record("database_loss", { healthStatus: 503, reportedDatabase: "unreachable", processStayedUp: true });
  });
});
