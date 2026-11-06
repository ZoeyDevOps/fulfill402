import { z } from "zod";
import { AVAILABLE_PAYMENT_MODES, PAYMENT_MODES, type PaymentMode } from "./constants.ts";
import { SafeError } from "./errors.ts";

/**
 * Service configuration contracts. Parsers read only the variables they name, report problems by
 * variable name (never by value), and leave secret files to the server runtime, which reads them.
 */
export type Env = Readonly<Record<string, string | undefined>>;

export const LOG_LEVELS = ["fatal", "error", "warn", "info", "debug"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export interface DbSettings {
  host: string;
  port: number;
  database: string;
  user: string;
  passwordFile: string;
}

export interface ApiSettings {
  paymentMode: PaymentMode;
  logLevel: LogLevel;
  host: string;
  port: number;
  db: DbSettings;
  webDistDir: string | undefined;
  fixtureDir: string | undefined;
}

export interface WorkerSettings {
  paymentMode: PaymentMode;
  logLevel: LogLevel;
  db: DbSettings;
  statusFile: string;
}

export interface BuyerSettings {
  paymentMode: PaymentMode;
  logLevel: LogLevel;
  stateDir: string;
  apiBaseUrl: string;
}

export interface RoleSettings {
  user: string;
  passwordFile: string;
}

export interface MigrateSettings {
  logLevel: LogLevel;
  host: string;
  port: number;
  database: string;
  admin: RoleSettings;
  migrator: RoleSettings;
  runtime: RoleSettings;
}

// Postgres identifiers the lab creates or connects as: lowercase, no quoting needed.
const identifier = z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/);
const hostname = z.string().regex(/^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$|^\[?[0-9A-Fa-f:]{2,39}\]?$/);
const port = z.coerce.number().int().min(1).max(65535);
const absolutePath = z.string().max(4096).regex(/^(?:\/|[A-Za-z]:[\\/])[^\0]*$/);
const logLevel = z.enum(LOG_LEVELS).default("info");

/** Hosts the API may bind. 0.0.0.0 is for the container, whose port Compose publishes on loopback only. */
export const API_BIND_HOSTS = ["127.0.0.1", "::1", "localhost", "0.0.0.0"] as const;

/** Hosts the buyer may call: the Compose service name or loopback. */
export const BUYER_API_HOSTS = ["api", "127.0.0.1", "localhost", "[::1]"] as const;

// Variables that would hand a server process a signing key. The API never receives the buyer signer.
const SIGNER_VARIABLE = /PRIVATE_KEY|MNEMONIC|SEED_PHRASE|SIGNER/i;
// Real-chain endpoints that simulated mode must not accept.
// Endpoints that could move money or settle a payment. Simulated mode refuses all four.
// `RECONCILER_RPC_URL_FILE` is deliberately NOT here: it names a read-only chain reader used only
// to settle an already-open real-mode payment (ADR-047), never to pay, and this build cannot
// create such a payment. ADR-049 records the conductor's decision to keep that exception narrow.
const REAL_ENDPOINT_VARIABLES = ["BASE_SEPOLIA_RPC_URL", "TESTNET_FACILITATOR_URL", "FACILITATOR_URL", "X402_FACILITATOR_URL"];

function invalid(names: readonly PropertyKey[]): never {
  const list = [...new Set(names.map(String))].sort().join(", ");
  throw new SafeError("invalid_config", `configuration variable ${list} is missing or invalid`);
}

function parse<T extends z.ZodRawShape>(shape: T, values: Record<string, unknown>): z.infer<z.ZodObject<T>> {
  const result = z.object(shape).safeParse(values);
  if (!result.success) invalid(result.error.issues.map(issue => issue.path[0] ?? "unknown"));
  return result.data;
}

function present(env: Env, name: string): boolean {
  const value = env[name];
  return value !== undefined && value !== "";
}

/** Refuses a configured signing key. The message names the variable, never its value. */
export function assertNoSigner(env: Env, service: string): void {
  const name = Object.keys(env).find(key => SIGNER_VARIABLE.test(key) && present(env, key));
  if (name) {
    throw new SafeError("signer_not_allowed", `${service} must not receive a signer or private key; remove ${name}`);
  }
}

/**
 * Reads PAYMENTS_MODE (default simulated). Base Sepolia is a known mode that this build cannot run;
 * every other value, including any mainnet name, is unsupported.
 */
export function parsePaymentMode(env: Env): PaymentMode {
  const raw = env["PAYMENTS_MODE"] ?? "simulated";
  const mode = PAYMENT_MODES.find(candidate => candidate === raw);
  if (!mode) {
    throw new SafeError("unsupported_profile", "PAYMENTS_MODE must be simulated; mainnet and other networks are not supported");
  }
  if (!AVAILABLE_PAYMENT_MODES.includes(mode)) {
    throw new SafeError("unsupported_profile", `PAYMENTS_MODE=${mode} is not available in this build`);
  }
  if (mode === "simulated") {
    const endpoint = REAL_ENDPOINT_VARIABLES.find(name => present(env, name));
    if (endpoint) {
      throw new SafeError("unsupported_profile",
        `simulated mode does not accept a real facilitator or payment RPC endpoint; remove ${endpoint}`
        + " (a read-only reconciliation endpoint is configured separately with RECONCILER_RPC_URL_FILE)");
    }
  }
  return mode;
}

const DB_SHAPE = {
  DB_HOST: hostname,
  DB_PORT: port.default(5432),
  DB_NAME: identifier,
  DB_USER: identifier,
  DB_PASSWORD_FILE: absolutePath,
};

function dbValues(env: Env) {
  return {
    DB_HOST: env["DB_HOST"],
    DB_PORT: env["DB_PORT"] || undefined,
    DB_NAME: env["DB_NAME"],
    DB_USER: env["DB_USER"],
    DB_PASSWORD_FILE: env["DB_PASSWORD_FILE"],
  };
}

function dbSettings(values: z.infer<z.ZodObject<typeof DB_SHAPE>>): DbSettings {
  return {
    host: values.DB_HOST,
    port: values.DB_PORT,
    database: values.DB_NAME,
    user: values.DB_USER,
    passwordFile: values.DB_PASSWORD_FILE,
  };
}

export function parseApiSettings(env: Env): ApiSettings {
  assertNoSigner(env, "the API");
  const paymentMode = parsePaymentMode(env);
  const values = parse(
    {
      ...DB_SHAPE,
      LOG_LEVEL: logLevel,
      API_HOST: z.enum(API_BIND_HOSTS).default("127.0.0.1"),
      API_PORT: port.default(3000),
      WEB_DIST_DIR: absolutePath.optional(),
      FIXTURE_DIR: absolutePath.optional(),
    },
    {
      ...dbValues(env),
      LOG_LEVEL: env["LOG_LEVEL"] || undefined,
      API_HOST: env["API_HOST"] || undefined,
      API_PORT: env["API_PORT"] || undefined,
      WEB_DIST_DIR: env["WEB_DIST_DIR"] || undefined,
      FIXTURE_DIR: env["FIXTURE_DIR"] || undefined,
    },
  );
  return {
    paymentMode,
    logLevel: values.LOG_LEVEL,
    host: values.API_HOST,
    port: values.API_PORT,
    db: dbSettings(values),
    webDistDir: values.WEB_DIST_DIR,
    fixtureDir: values.FIXTURE_DIR,
  };
}

export function parseWorkerSettings(env: Env): WorkerSettings {
  assertNoSigner(env, "the worker");
  const paymentMode = parsePaymentMode(env);
  const values = parse(
    { ...DB_SHAPE, LOG_LEVEL: logLevel, WORKER_STATUS_FILE: absolutePath },
    { ...dbValues(env), LOG_LEVEL: env["LOG_LEVEL"] || undefined, WORKER_STATUS_FILE: env["WORKER_STATUS_FILE"] },
  );
  return { paymentMode, logLevel: values.LOG_LEVEL, db: dbSettings(values), statusFile: values.WORKER_STATUS_FILE };
}

/** Accepts only http(s) origins on the Compose service name or loopback; returns the origin. */
export function parseBuyerApiBaseUrl(raw: string | undefined): string {
  let url: URL;
  try {
    url = new URL(raw ?? "");
  } catch {
    return invalid(["BUYER_API_BASE_URL"]);
  }
  const allowedHost = (BUYER_API_HOSTS as readonly string[]).includes(url.hostname);
  const plainOrigin = url.username === "" && url.password === "" && url.search === "" && url.hash === "" && url.pathname === "/";
  if ((url.protocol !== "http:" && url.protocol !== "https:") || !allowedHost || !plainOrigin) {
    invalid(["BUYER_API_BASE_URL"]);
  }
  return url.origin;
}

export function parseBuyerSettings(env: Env): BuyerSettings {
  // Simulated mode needs no signer; the Base Sepolia buyer key arrives with the M2 adapter.
  assertNoSigner(env, "the simulated buyer");
  const paymentMode = parsePaymentMode(env);
  const values = parse(
    { LOG_LEVEL: logLevel, BUYER_STATE_DIR: absolutePath },
    { LOG_LEVEL: env["LOG_LEVEL"] || undefined, BUYER_STATE_DIR: env["BUYER_STATE_DIR"] },
  );
  return {
    paymentMode,
    logLevel: values.LOG_LEVEL,
    stateDir: values.BUYER_STATE_DIR,
    apiBaseUrl: parseBuyerApiBaseUrl(env["BUYER_API_BASE_URL"] ?? "http://127.0.0.1:3402"),
  };
}

export function parseMigrateSettings(env: Env): MigrateSettings {
  assertNoSigner(env, "the migration tool");
  const values = parse(
    {
      LOG_LEVEL: logLevel,
      DB_HOST: hostname,
      DB_PORT: port.default(5432),
      DB_NAME: identifier,
      DB_ADMIN_USER: identifier,
      DB_ADMIN_PASSWORD_FILE: absolutePath,
      DB_MIGRATOR_USER: identifier,
      DB_MIGRATOR_PASSWORD_FILE: absolutePath,
      DB_RUNTIME_USER: identifier,
      DB_RUNTIME_PASSWORD_FILE: absolutePath,
    },
    {
      LOG_LEVEL: env["LOG_LEVEL"] || undefined,
      DB_HOST: env["DB_HOST"],
      DB_PORT: env["DB_PORT"] || undefined,
      DB_NAME: env["DB_NAME"],
      DB_ADMIN_USER: env["DB_ADMIN_USER"],
      DB_ADMIN_PASSWORD_FILE: env["DB_ADMIN_PASSWORD_FILE"],
      DB_MIGRATOR_USER: env["DB_MIGRATOR_USER"],
      DB_MIGRATOR_PASSWORD_FILE: env["DB_MIGRATOR_PASSWORD_FILE"],
      DB_RUNTIME_USER: env["DB_RUNTIME_USER"],
      DB_RUNTIME_PASSWORD_FILE: env["DB_RUNTIME_PASSWORD_FILE"],
    },
  );
  const roles = [values.DB_ADMIN_USER, values.DB_MIGRATOR_USER, values.DB_RUNTIME_USER];
  if (new Set(roles).size !== roles.length) invalid(["DB_ADMIN_USER", "DB_MIGRATOR_USER", "DB_RUNTIME_USER"]);
  return {
    logLevel: values.LOG_LEVEL,
    host: values.DB_HOST,
    port: values.DB_PORT,
    database: values.DB_NAME,
    admin: { user: values.DB_ADMIN_USER, passwordFile: values.DB_ADMIN_PASSWORD_FILE },
    migrator: { user: values.DB_MIGRATOR_USER, passwordFile: values.DB_MIGRATOR_PASSWORD_FILE },
    runtime: { user: values.DB_RUNTIME_USER, passwordFile: values.DB_RUNTIME_PASSWORD_FILE },
  };
}

/** M4 scenario controls (ADR-052). Off unless explicitly enabled; simulated behaviour is unchanged when off. */
export interface LabControlSettings {
  enabled: boolean;
  /** How long a parked barrier waits for its one release before releasing itself. */
  barrierTimeoutMs: number;
}

export const LAB_CONTROL_DEFAULTS: LabControlSettings = { enabled: false, barrierTimeoutMs: 30_000 };

export function parseLabControls(env: Env): LabControlSettings {
  const flag = env["LAB_CONTROLS_ENABLED"];
  const timeout = env["LAB_BARRIER_TIMEOUT_MS"];
  const invalid: string[] = [];
  if (flag !== undefined && flag !== "" && !["0", "1", "false", "true"].includes(flag)) invalid.push("LAB_CONTROLS_ENABLED");
  const barrierTimeoutMs = timeout === undefined || timeout === "" ? LAB_CONTROL_DEFAULTS.barrierTimeoutMs : Number(timeout);
  // Below the queue's 60 s job expiry, so a parked job is never expired and redelivered while it waits.
  if (!Number.isInteger(barrierTimeoutMs) || barrierTimeoutMs < 100 || barrierTimeoutMs > 50_000) invalid.push("LAB_BARRIER_TIMEOUT_MS");
  if (invalid.length > 0) throw new SafeError("invalid_config", `configuration variable ${invalid.join(", ")} is missing or invalid`);
  return { enabled: flag === "1" || flag === "true", barrierTimeoutMs };
}
