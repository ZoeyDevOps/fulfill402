import { pino, type DestinationStream, type Logger } from "pino";
import { isSafeError, LOG_LEVELS, type Env, type LogLevel } from "@fulfill402/contracts";

export type { Logger };

/**
 * Field paths censored before anything is written. Services log codes and states, not request
 * data; this is the second line of defense for values that should never reach a log.
 */
export const REDACTED_PATHS = [
  "password",
  "*.password",
  "db.password",
  "token",
  "*.token",
  "authorization",
  "*.authorization",
  "cookie",
  "*.cookie",
  "headers.authorization",
  "headers.cookie",
  "req.headers.authorization",
  "req.headers.cookie",
  'req.headers["payment-signature"]',
  "privateKey",
  "*.privateKey",
  "signature",
  "*.signature",
  "paymentSignature",
  "*.paymentSignature",
  "connectionString",
  "*.connectionString",
];

/** LOG_LEVEL for the logger that reports configuration errors, before configuration is parsed. */
export function logLevelFromEnv(env: Env = process.env): LogLevel {
  return LOG_LEVELS.find(level => level === env["LOG_LEVEL"]) ?? "info";
}

export function createLogger(service: string, level: LogLevel, destination?: DestinationStream): Logger {
  return pino(
    {
      level,
      base: { service },
      timestamp: pino.stdTimeFunctions.isoTime,
      redact: { paths: REDACTED_PATHS, censor: "[redacted]" },
      formatters: { level: label => ({ level: label }) },
    },
    // Synchronous stdout keeps log order exact and loses nothing when a refused service exits.
    destination ?? pino.destination({ fd: 1, sync: true }),
  );
}

/**
 * Log fields for an error. A SafeError's code and message are fixed text; anything else is
 * reduced to its type and, for database errors, the SQLSTATE, because driver messages and details
 * can quote values.
 */
export function errorFields(error: unknown): Record<string, string> {
  if (isSafeError(error)) return { code: error.code, reason: error.message };
  if (error instanceof Error) {
    const sqlState = (error as { code?: unknown }).code;
    if (typeof sqlState === "string" && /^[0-9A-Z]{5}$/.test(sqlState)) return { code: "database_error", sqlState };
    return { code: "internal", errorName: error.name };
  }
  return { code: "internal" };
}
