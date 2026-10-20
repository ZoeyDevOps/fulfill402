import pg from "pg";

export function requireDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error(
      "DATABASE_URL is required for this spike (a Postgres 17 server). " +
        "In the cloud session: scripts/m0/postgres17-native.sh init, then load .local/m0-postgres.env.",
    );
  }
  return url;
}

export function createPool(max = 10): pg.Pool {
  return new pg.Pool({ connectionString: requireDatabaseUrl(), max });
}

export async function serverVersion(pool: pg.Pool): Promise<string> {
  const { rows } = await pool.query("SHOW server_version");
  return rows[0].server_version as string;
}
