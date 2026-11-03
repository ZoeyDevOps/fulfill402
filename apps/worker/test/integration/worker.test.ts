import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createEvidenceLog } from "@fulfill402/contracts/evidence";
import { connectClient, provisionDatabase } from "@fulfill402/db";
import { createMigratedTestDatabase, createTestDatabase, dropAll, type TestDatabase } from "@fulfill402/db/testing";
import { GRACEFUL_STOP, secretFiles, startService, type ServiceProcess } from "@fulfill402/runtime/testing";
import { readStatus } from "../../src/status.ts";

const MAIN = fileURLToPath(new URL("../../src/main.ts", import.meta.url));
const HEALTHCHECK = fileURLToPath(new URL("../../src/healthcheck.ts", import.meta.url));
const evidence = createEvidenceLog("worker-host");
const databases: TestDatabase[] = [];
const running: ServiceProcess[] = [];
const scratch = mkdtempSync(join(tmpdir(), "f402-worker-"));
let db: TestDatabase;
let secrets: ReturnType<typeof secretFiles>;

function env(target: TestDatabase, statusFile: string, password = secrets.path("runtime")): Record<string, string> {
  return {
    DB_HOST: target.runtime.host,
    DB_PORT: String(target.runtime.port),
    DB_NAME: target.database,
    DB_USER: target.runtime.user,
    DB_PASSWORD_FILE: password,
    WORKER_STATUS_FILE: statusFile,
  };
}

function start(variables: Record<string, string>): ServiceProcess {
  const service = startService(MAIN, variables);
  running.push(service);
  return service;
}

function healthcheck(statusFile: string): number | null {
  return spawnSync(process.execPath, [HEALTHCHECK], { env: { WORKER_STATUS_FILE: statusFile }, encoding: "utf8" }).status;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function until(condition: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

beforeAll(async () => {
  db = await createMigratedTestDatabase();
  databases.push(db);
  secrets = secretFiles({ runtime: db.runtime.password });
});

afterAll(async () => {
  evidence.flush();
  await Promise.all(running.map(service => service.stop("SIGKILL")));
  secrets?.remove();
  rmSync(scratch, { recursive: true, force: true });
  await dropAll(databases);
});

describe("worker host", () => {
  it("checks the schema, starts the fixed child, reports idle, and stops cleanly", async () => {
    const statusFile = join(scratch, "a", "status.json");
    const worker = start(env(db, statusFile));
    const ready = await worker.waitForEvent("worker_ready");
    expect(ready).toMatchObject({ schemaVersion: 1, execution: "not_implemented" });
    const childPid = ready["childPid"] as number;
    expect(alive(childPid)).toBe(true);
    expect(childPid).not.toBe(worker.child.pid);
    expect(readStatus(statusFile)).toMatchObject({ state: "idle", childState: "ready", childPid, execution: "not_implemented" });
    expect(healthcheck(statusFile)).toBe(0);
    expect(worker.output()).not.toContain(db.runtime.password);

    const stopped = await worker.stop();
    // The child leaves with its supervisor on every platform: it exits when its IPC channel closes.
    await until(() => !alive(childPid), "the child to exit");
    if (GRACEFUL_STOP) {
      // Only a graceful stop runs the shutdown that records the stopped state.
      expect(stopped.code).toBe(0);
      expect(readStatus(statusFile)).toMatchObject({ state: "stopped" });
      expect(healthcheck(statusFile)).toBe(1);
    }
    evidence.record("idle_host", {
      childSeparateProcess: true,
      healthcheckWhileIdle: 0,
      cleanShutdown: GRACEFUL_STOP,
      childStoppedWithHost: true,
      healthcheckAfterStop: GRACEFUL_STOP ? 1 : null,
    });
  });

  it("does not pretend the child is alive after it dies", async () => {
    const statusFile = join(scratch, "b", "status.json");
    const worker = start(env(db, statusFile));
    const childPid = (await worker.waitForEvent("worker_ready"))["childPid"] as number;
    process.kill(childPid, "SIGKILL");
    const exit = await worker.exited;
    expect(exit.code).toBe(1);
    // Windows has no POSIX signals: a child killed from outside is reported without a signal name.
    const childExit = process.platform === "win32" ? { expected: false } : { signal: "SIGKILL", expected: false };
    expect(worker.logs().find(line => line["event"] === "worker.process_exited")).toMatchObject(childExit);
    expect(readStatus(statusFile)).toMatchObject({ state: "failed", childState: "exited" });
    expect(healthcheck(statusFile)).toBe(1);
    evidence.record("child_death_reported", { hostExitCode: 1, statusState: "failed", healthcheck: 1 });
  });

  it("refuses an unmigrated database and a signer without starting the child", async () => {
    const fresh = await createTestDatabase();
    databases.push(fresh);
    const admin = await connectClient(fresh.admin, "test-provision");
    await provisionDatabase(admin, { database: fresh.database, migrator: fresh.migrator, runtime: fresh.runtime });
    await admin.end();
    const freshSecrets = secretFiles({ runtime: fresh.runtime.password });
    const statusFile = join(scratch, "c", "status.json");
    const unmigrated = start(env(fresh, statusFile, freshSecrets.path("runtime")));
    expect((await unmigrated.exited).code).toBe(1);
    expect(unmigrated.logs().find(line => line["event"] === "startup_failed")).toMatchObject({ code: "schema_not_migrated" });
    expect(existsSync(statusFile)).toBe(false);
    freshSecrets.remove();

    const signer = start({ ...env(db, statusFile), BASE_SEPOLIA_SIGNER: `0x${"3d".repeat(32)}` });
    expect((await signer.exited).code).toBe(1);
    expect(signer.logs().find(line => line["event"] === "startup_failed")).toMatchObject({ code: "signer_not_allowed" });
    expect(signer.output()).not.toContain("3d3d3d3d");
    evidence.record("refusals", { unmigrated: "schema_not_migrated", signer: "signer_not_allowed", childStarted: false });
  });
});
