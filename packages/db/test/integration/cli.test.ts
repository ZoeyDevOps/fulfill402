import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { createEvidenceLog } from "@fulfill402/contracts/evidence";
import { secretFiles, startService } from "@fulfill402/runtime/testing";
import { createTestDatabase, dropAll, type TestDatabase } from "../../src/testing.ts";

const CLI = fileURLToPath(new URL("../../src/cli/migrate.ts", import.meta.url));
const evidence = createEvidenceLog("migrate-cli");
const databases: TestDatabase[] = [];

afterAll(async () => {
  evidence.flush();
  await dropAll(databases);
});

function env(db: TestDatabase, files: ReturnType<typeof secretFiles>, overrides: Record<string, string> = {}) {
  return {
    DB_HOST: db.admin.host,
    DB_PORT: String(db.admin.port),
    DB_NAME: db.database,
    DB_ADMIN_USER: db.admin.user,
    DB_ADMIN_PASSWORD_FILE: files.path("admin"),
    DB_MIGRATOR_USER: db.migrator.user,
    DB_MIGRATOR_PASSWORD_FILE: files.path("migrator"),
    DB_RUNTIME_USER: db.runtime.user,
    DB_RUNTIME_PASSWORD_FILE: files.path("runtime"),
    ...overrides,
  };
}

describe("migration step command", () => {
  it("sets up a fresh database, repeats as a no-op, and never prints a credential", async () => {
    const db = await createTestDatabase();
    databases.push(db);
    const files = secretFiles({ admin: db.admin.password, migrator: db.migrator.password, runtime: db.runtime.password, wrong: "0".repeat(40) });
    try {
      const first = startService(CLI, env(db, files));
      expect((await first.exited).code).toBe(0);
      expect(first.logs().find(line => line["event"] === "schema_step_applied")).toMatchObject({ appliedMigrations: [1, 2, 3], createdRoles: 2 });
      expect(first.logs().find(line => line["event"] === "schema_verified")).toMatchObject({ schemaVersion: 3, queue: "compatible" });

      const second = startService(CLI, env(db, files));
      expect((await second.exited).code).toBe(0);
      expect(second.logs().find(line => line["event"] === "schema_step_applied")).toMatchObject({ appliedMigrations: [], alreadyApplied: 3 });

      // A refused login fails at once with its own code instead of waiting for the database.
      const started = Date.now();
      const refused = startService(CLI, env(db, files, { DB_ADMIN_PASSWORD_FILE: files.path("wrong") }));
      expect((await refused.exited).code).toBe(1);
      expect(Date.now() - started).toBeLessThan(15_000);
      expect(refused.logs().find(line => line["event"] === "schema_step_failed")).toMatchObject({ code: "database_login_failed" });

      for (const output of [first.output(), second.output(), refused.output()]) {
        for (const secret of [db.admin.password, db.migrator.password, db.runtime.password]) expect(output).not.toContain(secret);
      }
      evidence.record("migrate_command", { firstApplied: [1], secondApplied: [], refusedLogin: "database_login_failed", retriedRefusedLogin: false, connectionValuesInOutput: false });
    } finally {
      files.remove();
    }
  });
});
