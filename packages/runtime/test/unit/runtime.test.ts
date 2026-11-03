import { cpSync, mkdtempSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterAll, describe, expect, it } from "vitest";
import { DATASET_SHA256, SafeError } from "@fulfill402/contracts";
import { createLogger, DEFAULT_FIXTURE_DIR, errorFields, loadApiConfig, loadDatasetFixture, readSecretFile } from "../../src/index.ts";

const scratch = mkdtempSync(join(tmpdir(), "f402-runtime-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function capture() {
  const lines: Record<string, unknown>[] = [];
  const stream = new Writable({
    write(chunk, _encoding, done) {
      lines.push(JSON.parse(chunk.toString()));
      done();
    },
  });
  return { lines, stream };
}

function code(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return (error as SafeError).code;
  }
  return undefined;
}

describe("logger", () => {
  it("redacts credential fields before writing", () => {
    const { lines, stream } = capture();
    const logger = createLogger("test", "info", stream);
    logger.info({ db: { password: "pw-value-123" }, headers: { authorization: "Bearer abc", cookie: "sid=1" }, token: "t", nested: { privateKey: "0xkey" } }, "x");
    const text = JSON.stringify(lines);
    for (const value of ["pw-value-123", "Bearer abc", "sid=1", '"t"', "0xkey"]) expect(text).not.toContain(value);
    expect(lines[0]).toMatchObject({ service: "test", level: "info" });
  });

  it("reduces errors to codes, keeping driver messages out", () => {
    expect(errorFields(new SafeError("schema_not_migrated", "fixed text"))).toEqual({ code: "schema_not_migrated", reason: "fixed text" });
    const driver = Object.assign(new Error('duplicate key value violates unique constraint: Key (token_hash)=(abc) exists'), { code: "23505" });
    expect(errorFields(driver)).toEqual({ code: "database_error", sqlState: "23505" });
    expect(errorFields(new TypeError("value secret-123 is not a function"))).toEqual({ code: "internal", errorName: "TypeError" });
  });
});

describe("secret files", () => {
  it("reads one value and refuses empty or malformed files without echoing them", () => {
    const good = join(scratch, "good");
    writeFileSync(good, "a".repeat(32) + "\n");
    expect(readSecretFile(good, "DB_PASSWORD_FILE")).toBe("a".repeat(32));
    for (const [name, content] of [["empty", ""], ["short", "abc\n"], ["spaces", "has spaces inside the value\n"], ["multi", `${"b".repeat(20)}\n${"c".repeat(20)}\n`]]) {
      const path = join(scratch, name!);
      writeFileSync(path, content!);
      try {
        readSecretFile(path, "DB_PASSWORD_FILE");
        expect.unreachable();
      } catch (error) {
        expect((error as SafeError).code).toBe("secret_file_unreadable");
        expect((error as SafeError).message).not.toContain(content!.trim().slice(0, 10) || "\u0000");
      }
    }
    expect(code(() => readSecretFile(join(scratch, "missing"), "DB_PASSWORD_FILE"))).toBe("secret_file_unreadable");
  });

  it("loads service configuration with the password from its file", () => {
    const file = join(scratch, "runtime");
    writeFileSync(file, "r".repeat(40));
    const config = loadApiConfig({ DB_HOST: "127.0.0.1", DB_NAME: "fulfill402", DB_USER: "fulfill402_app", DB_PASSWORD_FILE: file });
    expect(config.db).toEqual({ host: "127.0.0.1", port: 5432, database: "fulfill402", user: "fulfill402_app", password: "r".repeat(40) });
  });
});

describe("dataset fixture", () => {
  it("accepts the bundled fixture and refuses a changed copy", () => {
    expect(loadDatasetFixture().sha256).toBe(DATASET_SHA256);
    const copy = join(scratch, "fixtures");
    cpSync(DEFAULT_FIXTURE_DIR, copy, { recursive: true });
    appendFileSync(join(copy, "synthetic-sales-v1.csv"), "R013,2026-05,software,1,1\n");
    expect(code(() => loadDatasetFixture(copy))).toBe("fixture_mismatch");
    expect(code(() => loadDatasetFixture(join(scratch, "nowhere")))).toBe("fixture_mismatch");
  });
});
