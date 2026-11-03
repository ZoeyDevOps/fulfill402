import { readFileSync } from "node:fs";
import {
  parseApiSettings,
  parseBuyerSettings,
  parseMigrateSettings,
  parseWorkerSettings,
  SafeError,
  type ApiSettings,
  type BuyerSettings,
  type DbSettings,
  type Env,
  type LogLevel,
  type WorkerSettings,
} from "@fulfill402/contracts";

/** Connection details including the password read from its secret file. Never log this object. */
export interface DbCredentials {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
}

/**
 * Reads a secret file (one value, optional trailing newline). Errors name the variable that points
 * at the file, never the path's contents.
 */
export function readSecretFile(path: string, variable: string): string {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new SafeError("secret_file_unreadable", `the secret file named by ${variable} cannot be read`);
  }
  const value = text.replace(/\r?\n$/, "");
  if (!/^[\x21-\x7e]{16,256}$/.test(value)) {
    throw new SafeError("secret_file_unreadable", `the secret file named by ${variable} is empty or malformed`);
  }
  return value;
}

function credentials(db: DbSettings, variable: string): DbCredentials {
  return { host: db.host, port: db.port, database: db.database, user: db.user, password: readSecretFile(db.passwordFile, variable) };
}

export type ApiConfig = Omit<ApiSettings, "db"> & { db: DbCredentials };
export type WorkerConfig = Omit<WorkerSettings, "db"> & { db: DbCredentials };
export type BuyerConfig = BuyerSettings;

export interface MigrateConfig {
  logLevel: LogLevel;
  admin: DbCredentials;
  migrator: DbCredentials;
  runtime: DbCredentials;
}

export function loadApiConfig(env: Env = process.env): ApiConfig {
  const settings = parseApiSettings(env);
  return { ...settings, db: credentials(settings.db, "DB_PASSWORD_FILE") };
}

export function loadWorkerConfig(env: Env = process.env): WorkerConfig {
  const settings = parseWorkerSettings(env);
  return { ...settings, db: credentials(settings.db, "DB_PASSWORD_FILE") };
}

export function loadBuyerConfig(env: Env = process.env): BuyerConfig {
  return parseBuyerSettings(env);
}

export function loadMigrateConfig(env: Env = process.env): MigrateConfig {
  const settings = parseMigrateSettings(env);
  const at = (role: { user: string; passwordFile: string }, variable: string): DbCredentials => ({
    host: settings.host,
    port: settings.port,
    database: settings.database,
    user: role.user,
    password: readSecretFile(role.passwordFile, variable),
  });
  return {
    logLevel: settings.logLevel,
    admin: at(settings.admin, "DB_ADMIN_PASSWORD_FILE"),
    migrator: at(settings.migrator, "DB_MIGRATOR_PASSWORD_FILE"),
    runtime: at(settings.runtime, "DB_RUNTIME_PASSWORD_FILE"),
  };
}
