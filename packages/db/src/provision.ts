import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import type pg from "pg";
import { SafeError } from "@fulfill402/contracts";

export interface RoleCredential {
  user: string;
  password: string;
}

export interface ProvisionRequest {
  database: string;
  migrator: RoleCredential;
  runtime: RoleCredential;
}

/** Advisory lock that serializes provisioning of the cluster-wide roles. */
const PROVISION_LOCK_KEY = 4_024_020_002n;

/**
 * A SCRAM-SHA-256 verifier (RFC 7677) in the form PostgreSQL stores, so CREATE ROLE never carries
 * the password itself. The lab's generated passwords are ASCII, which SASLprep leaves unchanged.
 */
export function scramVerifier(password: string, salt: Buffer = randomBytes(16), iterations = 4096): string {
  if (!/^[\x21-\x7e]+$/.test(password)) throw new SafeError("secret_file_unreadable", "database passwords must be printable ASCII");
  const salted = pbkdf2Sync(password, salt, iterations, 32, "sha256");
  const clientKey = createHmac("sha256", salted).update("Client Key").digest();
  const storedKey = createHash("sha256").update(clientKey).digest();
  const serverKey = createHmac("sha256", salted).update("Server Key").digest();
  return `SCRAM-SHA-256$${iterations}:${salt.toString("base64")}$${storedKey.toString("base64")}:${serverKey.toString("base64")}`;
}

interface RoleRow {
  rolsuper: boolean;
  rolcreaterole: boolean;
  rolcreatedb: boolean;
  rolreplication: boolean;
  rolbypassrls: boolean;
  rolcanlogin: boolean;
}

/**
 * Creates the migration and runtime login roles if they do not exist and gives them only database
 * access: both may connect, only the migration role may create schemas. Existing roles keep their
 * passwords; a pre-existing role with elevated attributes is refused. Runs as the administrative
 * role, connected to the target database. Identifiers come from validated configuration.
 */
export async function provisionDatabase(admin: pg.Client, request: ProvisionRequest): Promise<{ createdRoles: string[] }> {
  const ident = (name: string) => admin.escapeIdentifier(name);
  const createdRoles: string[] = [];
  await admin.query("SELECT pg_advisory_lock($1)", [PROVISION_LOCK_KEY.toString()]);
  try {
    for (const role of [request.migrator, request.runtime]) {
      const { rows } = await admin.query<RoleRow>(
        "SELECT rolsuper, rolcreaterole, rolcreatedb, rolreplication, rolbypassrls, rolcanlogin FROM pg_roles WHERE rolname = $1",
        [role.user],
      );
      const existing = rows[0];
      if (!existing) {
        await admin.query(
          `CREATE ROLE ${ident(role.user)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD ${admin.escapeLiteral(scramVerifier(role.password))}`,
        );
        createdRoles.push(role.user);
      } else if (existing.rolsuper || existing.rolcreaterole || existing.rolcreatedb || existing.rolreplication || existing.rolbypassrls || !existing.rolcanlogin) {
        throw new SafeError("runtime_role_too_privileged", `existing role ${role.user} must be a plain login role`);
      }
    }
    const database = ident(request.database);
    await admin.query(`REVOKE ALL ON DATABASE ${database} FROM PUBLIC`);
    await admin.query(`GRANT CONNECT ON DATABASE ${database} TO ${ident(request.migrator.user)}, ${ident(request.runtime.user)}`);
    await admin.query(`GRANT CREATE ON DATABASE ${database} TO ${ident(request.migrator.user)}`);
    await admin.query(`REVOKE CREATE, TEMPORARY ON DATABASE ${database} FROM ${ident(request.runtime.user)}`);
  } finally {
    await admin.query("SELECT pg_advisory_unlock($1)", [PROVISION_LOCK_KEY.toString()]).catch(() => undefined);
  }
  return { createdRoles };
}
