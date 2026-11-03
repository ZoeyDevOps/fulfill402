import { SafeError } from "@fulfill402/contracts";
import { applyRuntimeAccess } from "./access.ts";
import { assertSupportedServer, connectClient, type ConnectionInfo } from "./connection.ts";
import { runMigrations, type MigrationRunResult } from "./migrate.ts";
import type { Migration } from "./migrations.ts";
import { provisionDatabase } from "./provision.ts";
import { installQueue } from "./queue.ts";

export interface SetupRequest {
  admin: ConnectionInfo;
  migrator: ConnectionInfo;
  runtime: ConnectionInfo;
  migrations?: Migration[];
}

export interface SetupResult extends MigrationRunResult {
  createdRoles: string[];
  serverVersion: string;
}

/**
 * The whole schema step, as three separate roles: the administrative role provisions the two
 * login roles; the migration role applies SQL migrations, installs the queue schema and grants
 * runtime access. The runtime role is never used to change the schema.
 */
export async function setupDatabase(request: SetupRequest): Promise<SetupResult> {
  const sameDatabase = [request.migrator, request.runtime].every(
    info => info.host === request.admin.host && info.port === request.admin.port && info.database === request.admin.database,
  );
  if (!sameDatabase) throw new SafeError("invalid_config", "all three roles must target the same database");

  const admin = await connectClient(request.admin, "fulfill402-provision");
  let createdRoles: string[];
  let serverVersion: string;
  try {
    serverVersion = (await assertSupportedServer(admin)).version;
    ({ createdRoles } = await provisionDatabase(admin, {
      database: request.admin.database,
      migrator: { user: request.migrator.user, password: request.migrator.password },
      runtime: { user: request.runtime.user, password: request.runtime.password },
    }));
  } finally {
    await admin.end().catch(() => undefined);
  }

  const result = await runMigrations(request.migrator, request.migrations ? { migrations: request.migrations } : {});
  await installQueue(request.migrator);
  const migrator = await connectClient(request.migrator, "fulfill402-access");
  try {
    await applyRuntimeAccess(migrator, request.runtime.user);
  } finally {
    await migrator.end().catch(() => undefined);
  }
  return { ...result, createdRoles, serverVersion };
}
