/** Public API error codes from docs/05, plus generic HTTP outcomes. */
export const PUBLIC_ERROR_CODES = [
  "invalid_request",
  "idempotency_conflict",
  "payment_policy_rejected",
  "authorization_bound_elsewhere",
  "settlement_unresolved",
  "quote_expired",
  "execution_failed",
  "unauthorized",
  "result_not_ready",
  "unsupported_profile",
  "not_found",
  "method_not_allowed",
  "internal",
] as const;

/** Reasons a service, migration or lab script refuses to start or continue. */
export const STARTUP_ERROR_CODES = [
  "invalid_config",
  "unsupported_profile",
  "signer_not_allowed",
  "secret_file_unreadable",
  "database_unreachable",
  "database_login_failed",
  "unsupported_database",
  "schema_not_migrated",
  "schema_checksum_mismatch",
  "schema_ahead_of_code",
  "schema_drift",
  "migration_files_invalid",
  "queue_schema_incompatible",
  "runtime_role_too_privileged",
  "runtime_access_missing",
  "fixture_mismatch",
  "ui_assets_missing",
] as const;

/** Domain operation outcomes surfaced by the persistence layer. */
export const DOMAIN_ERROR_CODES = ["active_run_exists", "run_not_found", "unsafe_event"] as const;

export type PublicErrorCode = (typeof PUBLIC_ERROR_CODES)[number];
export type StartupErrorCode = (typeof STARTUP_ERROR_CODES)[number];
export type DomainErrorCode = (typeof DOMAIN_ERROR_CODES)[number];
export type SafeErrorCode = PublicErrorCode | StartupErrorCode | DomainErrorCode;

/**
 * An error whose code and message are fixed by the code that throws it, so both can be logged and
 * shown. Never put configuration values, secrets, SQL details or request data in the message.
 */
export class SafeError extends Error {
  readonly code: SafeErrorCode;

  constructor(code: SafeErrorCode, message: string) {
    super(message);
    this.name = "SafeError";
    this.code = code;
  }
}

export function isSafeError(error: unknown): error is SafeError {
  return error instanceof SafeError;
}
