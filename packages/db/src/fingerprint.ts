import { createHash } from "node:crypto";
import type pg from "pg";

/**
 * A SHA-256 over the definitions in the `app` schema: tables and columns, constraints, indexes,
 * triggers with their enabled state, and function bodies. The migration runner records it with
 * each migration; the runner and every service compare the live value, so a trigger disabled or a
 * check dropped by hand is detected even though the migration history still matches.
 *
 * It reads only catalogs every role can read, so the migration and runtime roles compute the same
 * value. Changing this query changes every fingerprint and needs its own migration path.
 */
const FINGERPRINT_QUERY = `
  SELECT kind, name, definition FROM (
    SELECT 'column' AS kind, c.relname || '.' || a.attname AS name,
           format_type(a.atttypid, a.atttypmod) || ' notnull=' || a.attnotnull::text
             || ' default=' || coalesce(pg_get_expr(d.adbin, d.adrelid), '') AS definition
      FROM pg_attribute a
      JOIN pg_class c ON c.oid = a.attrelid
      LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
     WHERE c.relnamespace = 'app'::regnamespace AND c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped
    UNION ALL
    SELECT 'constraint', conrelid::regclass::text || '.' || conname,
           pg_get_constraintdef(oid, true) || ' deferrable=' || condeferrable::text || ' deferred=' || condeferred::text
      FROM pg_constraint WHERE connamespace = 'app'::regnamespace
    UNION ALL
    SELECT 'index', indexname, indexdef FROM pg_indexes WHERE schemaname = 'app'
    UNION ALL
    SELECT 'trigger', t.tgrelid::regclass::text || '.' || t.tgname, pg_get_triggerdef(t.oid, true) || ' enabled=' || t.tgenabled::text
      FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
     WHERE c.relnamespace = 'app'::regnamespace AND NOT t.tgisinternal
    UNION ALL
    SELECT 'function', p.oid::regprocedure::text, pg_get_functiondef(p.oid)
      FROM pg_proc p WHERE p.pronamespace = 'app'::regnamespace
  ) definitions
  ORDER BY kind COLLATE "C", name COLLATE "C"`;

interface Queryable {
  query<R extends pg.QueryResultRow = pg.QueryResultRow>(text: string, values?: unknown[]): Promise<pg.QueryResult<R>>;
}

export async function schemaFingerprint(db: Queryable): Promise<string> {
  const { rows } = await db.query<{ kind: string; name: string; definition: string }>(FINGERPRINT_QUERY);
  const hash = createHash("sha256");
  for (const row of rows) hash.update(`${row.kind}\u0000${row.name}\u0000${row.definition}\u0000`);
  return hash.digest("hex");
}
