import { describe, expect, it } from "vitest";
import {
  parseLabControls,
  parseApiSettings,
  parseBuyerSettings,
  parseMigrateSettings,
  parsePaymentMode,
  parseWorkerSettings,
  SafeError,
} from "../../src/index.ts";

const db = {
  DB_HOST: "postgres",
  DB_NAME: "fulfill402",
  DB_USER: "fulfill402_app",
  DB_PASSWORD_FILE: "/run/secrets/db_runtime_password",
};

function failure(run: () => unknown): SafeError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(SafeError);
    return error as SafeError;
  }
  throw new Error("expected a SafeError");
}

describe("payment mode", () => {
  it("defaults to simulated", () => {
    expect(parsePaymentMode({})).toBe("simulated");
    expect(parsePaymentMode({ PAYMENTS_MODE: "simulated" })).toBe("simulated");
  });

  for (const value of ["base", "base-mainnet", "mainnet", "eip155:8453", "ethereum", "SIMULATED", ""]) {
    it(`rejects ${JSON.stringify(value)} without echoing it`, () => {
      const error = failure(() => parsePaymentMode({ PAYMENTS_MODE: value }));
      expect(error.code).toBe("unsupported_profile");
      expect(error.message).toBe("PAYMENTS_MODE must be simulated; mainnet and other networks are not supported");
    });
  }

  it("knows base-sepolia but refuses it in this build", () => {
    const error = failure(() => parsePaymentMode({ PAYMENTS_MODE: "base-sepolia" }));
    expect(error.code).toBe("unsupported_profile");
    expect(error.message).toContain("not available in this build");
  });

  it("refuses real endpoints in simulated mode, naming only the variable", () => {
    const error = failure(() => parsePaymentMode({ TESTNET_FACILITATOR_URL: "https://user:pw@facilitator.invalid/" }));
    expect(error.code).toBe("unsupported_profile");
    expect(error.message).toContain("TESTNET_FACILITATOR_URL");
    expect(error.message).not.toContain("facilitator.invalid");
    expect(error.message).toContain("RECONCILER_RPC_URL_FILE");
  });

  it("accepts a read-only reconciliation endpoint in simulated mode (ADR-049)", () => {
    // The exception is narrow on purpose: one variable, read-only, and only for settling an
    // already-open real-mode payment, which this build cannot create.
    expect(parsePaymentMode({ RECONCILER_RPC_URL_FILE: "/run/secrets/reconciler_rpc_url" })).toBe("simulated");
    for (const name of ["BASE_SEPOLIA_RPC_URL", "TESTNET_FACILITATOR_URL", "FACILITATOR_URL", "X402_FACILITATOR_URL"]) {
      expect(failure(() => parsePaymentMode({ [name]: "https://endpoint.invalid/" })).code).toBe("unsupported_profile");
    }
  });
});

describe("service settings", () => {
  it("parses the API settings with defaults", () => {
    expect(parseApiSettings(db)).toEqual({
      paymentMode: "simulated",
      logLevel: "info",
      host: "127.0.0.1",
      port: 3000,
      db: { host: "postgres", port: 5432, database: "fulfill402", user: "fulfill402_app", passwordFile: "/run/secrets/db_runtime_password" },
      webDistDir: undefined,
      fixtureDir: undefined,
    });
  });

  it("never lets the API receive a signer", () => {
    const secret = "0x" + "ab".repeat(32);
    for (const name of ["BUYER_PRIVATE_KEY", "PRIVATE_KEY", "BASE_SEPOLIA_SIGNER", "WALLET_MNEMONIC"]) {
      const error = failure(() => parseApiSettings({ ...db, [name]: secret }));
      expect(error.code).toBe("signer_not_allowed");
      expect(error.message).toContain(name);
      expect(error.message).not.toContain(secret);
    }
    expect(failure(() => parseWorkerSettings({ ...db, WORKER_STATUS_FILE: "/tmp/s.json", BUYER_PRIVATE_KEY: "x" })).code).toBe(
      "signer_not_allowed",
    );
  });

  it("reports invalid variables by name only", () => {
    const error = failure(() => parseApiSettings({ ...db, DB_PORT: "99999", API_HOST: "203.0.113.7", DB_USER: "Robert'); DROP" }));
    expect(error.code).toBe("invalid_config");
    expect(error.message).toBe("configuration variable API_HOST, DB_PORT, DB_USER is missing or invalid");
  });

  it("requires an absolute secret file path", () => {
    expect(failure(() => parseApiSettings({ ...db, DB_PASSWORD_FILE: "secrets/db" })).code).toBe("invalid_config");
  });

  it("limits the buyer to the Compose service or loopback origins", () => {
    const base = { BUYER_STATE_DIR: "/var/lib/fulfill402/buyer" };
    expect(parseBuyerSettings(base).apiBaseUrl).toBe("http://127.0.0.1:3402");
    expect(parseBuyerSettings({ ...base, BUYER_API_BASE_URL: "http://api:3000" }).apiBaseUrl).toBe("http://api:3000");
    for (const url of ["http://example.com", "file:///etc/passwd", "http://user:pw@api:3000", "http://api:3000/x?y=1", "not a url"]) {
      const error = failure(() => parseBuyerSettings({ ...base, BUYER_API_BASE_URL: url }));
      expect(error.code).toBe("invalid_config");
      expect(error.message).not.toContain(url);
    }
  });

  it("requires three distinct database roles for migration", () => {
    const env = {
      DB_HOST: "postgres",
      DB_NAME: "fulfill402",
      DB_ADMIN_USER: "postgres",
      DB_ADMIN_PASSWORD_FILE: "/run/secrets/a",
      DB_MIGRATOR_USER: "fulfill402_migrator",
      DB_MIGRATOR_PASSWORD_FILE: "/run/secrets/m",
      DB_RUNTIME_USER: "fulfill402_app",
      DB_RUNTIME_PASSWORD_FILE: "/run/secrets/r",
    };
    expect(parseMigrateSettings(env).runtime.user).toBe("fulfill402_app");
    expect(failure(() => parseMigrateSettings({ ...env, DB_RUNTIME_USER: "fulfill402_migrator" })).code).toBe("invalid_config");
  });
});

describe("M4 lab control settings", () => {
  it("are off with a 30 s barrier timeout by default", () => {
    expect(parseLabControls({})).toEqual({ enabled: false, barrierTimeoutMs: 30_000 });
    expect(parseLabControls({ LAB_CONTROLS_ENABLED: "0" })).toEqual({ enabled: false, barrierTimeoutMs: 30_000 });
    expect(parseLabControls({ LAB_CONTROLS_ENABLED: "true", LAB_BARRIER_TIMEOUT_MS: "500" })).toEqual({ enabled: true, barrierTimeoutMs: 500 });
  });

  it("refuse anything else by variable name only", () => {
    for (const env of [{ LAB_CONTROLS_ENABLED: "yes" }, { LAB_BARRIER_TIMEOUT_MS: "99" }, { LAB_BARRIER_TIMEOUT_MS: "120001" }, { LAB_BARRIER_TIMEOUT_MS: "1.5" }]) {
      expect(() => parseLabControls(env)).toThrow(/LAB_(CONTROLS_ENABLED|BARRIER_TIMEOUT_MS) is missing or invalid/);
    }
  });
});
