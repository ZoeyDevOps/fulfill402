import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SafeError } from "@fulfill402/contracts";
import { compareHistory, loadMigrations, MIGRATIONS_DIR, scramVerifier } from "../../src/index.ts";

function code(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return (error as SafeError).code;
  }
  return undefined;
}

describe("bundled migrations", () => {
  it("are ordered, contiguous and checksummed over their exact text", () => {
    const migrations = loadMigrations();
    expect(migrations.map(m => [m.version, m.name])).toEqual([[1, "foundation"], [2, "pre_claim_failure"], [3, "payment_reconciliation"]]);
    for (const migration of migrations) {
      const text = readFileSync(join(MIGRATIONS_DIR, `${String(migration.version).padStart(4, "0")}_${migration.name}.sql`), "utf8");
      expect(text).not.toContain("\r");
      expect(migration.checksum).toBe(createHash("sha256").update(text).digest("hex"));
    }
  });

  it("contain no transaction control, role names or secrets", () => {
    for (const { sql: text } of loadMigrations()) {
      // plpgsql blocks use BEGIN ... END; transaction statements end in a semicolon.
      expect(text).not.toMatch(/^\s*(BEGIN|COMMIT|ROLLBACK|START TRANSACTION)\s*;/im);
      expect(text).not.toMatch(/^\s*(GRANT|REVOKE)\b|CREATE ROLE|\bPASSWORD\s+'/im);
    }
  });
});

describe("history comparison", () => {
  const files = loadMigrations();
  const applied = files.map(({ version, name, checksum }) => ({ version, name, checksum }));

  it("reports nothing pending for an identical history and everything for an empty one", () => {
    expect(compareHistory(applied, files).pending).toEqual([]);
    expect(compareHistory([], files).pending.map(m => m.version)).toEqual([1, 2, 3]);
  });

  it("refuses a changed checksum or name, an unknown version, and gaps", () => {
    expect(code(() => compareHistory([{ ...applied[0]!, checksum: "0".repeat(64) }], files))).toBe("schema_checksum_mismatch");
    expect(code(() => compareHistory([{ ...applied[0]!, name: "renamed" }], files))).toBe("schema_checksum_mismatch");
    expect(code(() => compareHistory([...applied, { version: 4, name: "later", checksum: "0".repeat(64) }], files))).toBe("schema_ahead_of_code");
  });
});

describe("SCRAM verifier", () => {
  it("has PostgreSQL's stored form and never contains the password", () => {
    const password = "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6";
    const verifier = scramVerifier(password, Buffer.alloc(16, 7));
    expect(verifier).toMatch(/^SCRAM-SHA-256\$4096:[A-Za-z0-9+/=]{24}\$[A-Za-z0-9+/=]{44}:[A-Za-z0-9+/=]{44}$/);
    expect(verifier).not.toContain(password);
    expect(scramVerifier(password, Buffer.alloc(16, 7))).toBe(verifier);
    expect(scramVerifier(password)).not.toBe(verifier);
    expect(code(() => scramVerifier("has space"))).toBe("secret_file_unreadable");
  });
});

describe("startup retry", () => {
  it("retries only while the database is unreachable", async () => {
    const { retryWhileUnreachable } = await import("../../src/index.ts");
    let calls = 0;
    const refused = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:5432"), { code: "ECONNREFUSED" });
    expect(
      await retryWhileUnreachable(
        async () => {
          calls += 1;
          if (calls < 3) throw refused;
          return "ready";
        },
        { intervalMs: 1 },
      ),
    ).toBe("ready");
    expect(calls).toBe(3);

    for (const error of [
      new SafeError("schema_not_migrated", "pending"),
      new SafeError("database_login_failed", "refused"),
      Object.assign(new Error("password authentication failed"), { code: "28P01" }),
    ]) {
      let attempts = 0;
      await expect(
        retryWhileUnreachable(async () => {
          attempts += 1;
          throw error;
        }, { intervalMs: 1 }),
      ).rejects.toBe(error);
      expect(attempts).toBe(1);
    }

    await expect(retryWhileUnreachable(async () => Promise.reject(refused), { intervalMs: 1, timeoutMs: 20 })).rejects.toMatchObject({
      code: "database_unreachable",
    });
  });
});
