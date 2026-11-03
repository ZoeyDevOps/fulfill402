import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SafeError } from "@fulfill402/contracts";

export interface Migration {
  version: number;
  name: string;
  /** SHA-256 of the file's UTF-8 bytes after CRLF normalization. */
  checksum: string;
  sql: string;
}

export interface AppliedMigration {
  version: number;
  name: string;
  checksum: string;
}

export const MIGRATIONS_DIR = fileURLToPath(new URL("../migrations/", import.meta.url));

const FILE = /^(\d{4})_([a-z0-9_]{1,60})\.sql$/;

/** Reads the ordered migration files. Versions must start at 1 and be contiguous. */
export function loadMigrations(dir: string = MIGRATIONS_DIR): Migration[] {
  const migrations = readdirSync(dir)
    .filter(file => file.endsWith(".sql"))
    .map(file => {
      const match = FILE.exec(file);
      if (!match) throw new SafeError("migration_files_invalid", "migration file names must look like 0001_name.sql");
      // Line endings are normalized so a checkout's line-ending conversion cannot change a checksum.
      const sql = readFileSync(join(dir, file), "utf8").replace(/\r\n/g, "\n");
      return {
        version: Number(match[1]),
        name: match[2]!,
        checksum: createHash("sha256").update(sql, "utf8").digest("hex"),
        sql,
      };
    })
    .sort((a, b) => a.version - b.version);
  migrations.forEach((migration, index) => {
    if (migration.version !== index + 1) {
      throw new SafeError("migration_files_invalid", "migration versions must start at 1 and have no gaps or duplicates");
    }
  });
  if (migrations.length === 0) throw new SafeError("migration_files_invalid", "no migration files found");
  return migrations;
}

/**
 * Compares the database's history with the bundled files. Every applied migration must match a
 * file exactly (version, name and checksum); the remaining files are pending.
 */
export function compareHistory(applied: readonly AppliedMigration[], migrations: readonly Migration[]): { pending: Migration[] } {
  const byVersion = new Map(migrations.map(migration => [migration.version, migration]));
  for (const row of applied) {
    const file = byVersion.get(row.version);
    if (!file) {
      throw new SafeError("schema_ahead_of_code", `the database has migration ${row.version}, which this build does not contain`);
    }
    if (file.name !== row.name || file.checksum !== row.checksum) {
      throw new SafeError("schema_checksum_mismatch", `applied migration ${row.version} differs from the bundled file`);
    }
  }
  const latest = applied.reduce((max, row) => Math.max(max, row.version), 0);
  if (applied.length !== latest) {
    throw new SafeError("schema_checksum_mismatch", "the migration history has gaps");
  }
  return { pending: migrations.filter(migration => migration.version > latest) };
}
