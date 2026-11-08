import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Request, RequestHandler } from "express";
import type pg from "pg";
import { SafeError } from "@fulfill402/contracts";

export interface AuthConfig {
  publicOrigin: string;
  buyerToken: string;
  operatorBootstrapCode: string;
  internalHost?: string;
  now?: () => number;
  sessionTtlMs?: number;
  bootstrapWindowMs?: number;
  bootstrapLimit?: number;
}

export interface Principal { role: "operator" | "buyer"; buyerId: string }
export const LOCAL_BUYER_ID = "local-buyer";
export const SESSION_COOKIE = "f402_session";
const digest = (value: string): string => createHash("sha256").update(value, "utf8").digest("hex");

function sameDigest(left: string, right: string): boolean {
  return timingSafeEqual(Buffer.from(digest(left), "hex"), Buffer.from(digest(right), "hex"));
}

function cookie(req: Request): string | undefined {
  const raw = req.headers.cookie;
  if (!raw || raw.length > 4096) return undefined;
  const matches = raw.split(";").map(part => part.trim()).filter(part => part.startsWith(`${SESSION_COOKIE}=`));
  if (matches.length !== 1) return undefined;
  const value = matches[0]!.slice(SESSION_COOKIE.length + 1);
  return /^f402_session_[0-9a-f]{64}$/.test(value) ? value : undefined;
}

function bearer(req: Request): string | undefined {
  const raw = req.headers.authorization;
  const match = typeof raw === "string" && /^Bearer (f402_buyer_[0-9a-f]{64})$/i.exec(raw);
  return match ? match[1] : undefined;
}

export interface AuthService {
  hostGuard: RequestHandler;
  jsonMutation: RequestHandler;
  buyer: RequestHandler;
  operator: RequestHandler;
  either: RequestHandler;
  /** The request's principal without answering it, for routes whose refusal must not be a 401 (M6 export). */
  identify(req: Request): Promise<Principal | undefined>;
  bootstrap(req: Request): Promise<{ token: string; maxAgeSeconds: number } | "limited" | "invalid">;
  revoke(req: Request): Promise<void>;
  secureCookie: boolean;
}

/** The configured token is the sole buyer principal; the database retains only its digest. */
export async function createAuth(pool: pg.Pool, config: AuthConfig): Promise<AuthService> {
  let origin: URL;
  try { origin = new URL(config.publicOrigin); } catch { throw new SafeError("invalid_config", "API_PUBLIC_ORIGIN must be a loopback origin"); }
  if (!["http:", "https:"].includes(origin.protocol) || !["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname)
      || origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash
      || config.publicOrigin !== origin.origin) {
    throw new SafeError("invalid_config", "API_PUBLIC_ORIGIN must be a loopback origin");
  }
  if (!/^f402_buyer_[0-9a-f]{64}$/.test(config.buyerToken) || !/^[0-9a-f]{32}$/.test(config.operatorBootstrapCode)) {
    throw new SafeError("invalid_config", "the configured local credentials are malformed");
  }
  const allowedHosts = new Set([origin.host, config.internalHost ?? "api:3000"]);
  if ([...allowedHosts].some(host => !/^(?:127\.0\.0\.1|localhost|\[::1\]|api):[0-9]{1,5}$/.test(host) && host !== origin.host)) {
    throw new SafeError("invalid_config", "the internal API authority is invalid");
  }
  const now = config.now ?? Date.now;
  const ttl = config.sessionTtlMs ?? 60 * 60 * 1000;
  const windowMs = config.bootstrapWindowMs ?? 60_000;
  const limit = config.bootstrapLimit ?? 5;
  let windowStart = now();
  let attempts = 0;
  const buyerHash = digest(config.buyerToken);
  await pool.query(
    "INSERT INTO app.local_sessions (token_hash, role, expires_at) VALUES ($1, 'buyer', now() + interval '1 year') ON CONFLICT (token_hash) DO NOTHING",
    [buyerHash],
  );

  async function principal(req: Request): Promise<Principal | undefined> {
    const token = req.headers.authorization ? bearer(req) : cookie(req);
    if (!token) return undefined;
    if (req.headers.authorization && !sameDigest(token, config.buyerToken)) return undefined;
    const { rows } = await pool.query<{ role: "operator" | "buyer" }>(
      "SELECT role FROM app.local_sessions WHERE token_hash = $1 AND expires_at > now()",
      [digest(token)],
    );
    const role = rows[0]?.role;
    if (!role || (req.headers.authorization && role !== "buyer") || (!req.headers.authorization && role !== "operator")) return undefined;
    return { role, buyerId: LOCAL_BUYER_ID };
  }

  function requireRole(roles: readonly Principal["role"][]): RequestHandler {
    return async (req, res, next) => {
      const identity = await principal(req);
      if (!identity || !roles.includes(identity.role)) {
        res.status(401).set("Cache-Control", "no-store").json({ error: "unauthorized" });
        return;
      }
      res.locals["principal"] = identity;
      next();
    };
  }

  return {
    secureCookie: origin.protocol === "https:",
    hostGuard: (req, res, next) => {
      if (!req.headers.host || !allowedHosts.has(req.headers.host.toLowerCase())) {
        res.status(400).json({ error: "invalid_request" });
        return;
      }
      const requestOrigin = req.headers.origin;
      if (requestOrigin !== undefined && requestOrigin !== origin.origin) {
        res.status(403).json({ error: "unauthorized" });
        return;
      }
      res.setHeader("Cache-Control", "no-store");
      next();
    },
    jsonMutation: (req, res, next) => {
      if (!req.is("application/json")) {
        res.status(400).json({ error: "invalid_request" });
        return;
      }
      // Cookie mutations and unauthenticated bootstrap are browser operations: only an already
      // authenticated buyer (a bearer credential checked before this guard) is exempt from Origin.
      const principal = res.locals["principal"] as Principal | undefined;
      if (principal?.role !== "buyer" && req.headers.origin !== origin.origin) {
        res.status(403).json({ error: "unauthorized" });
        return;
      }
      next();
    },
    buyer: requireRole(["buyer"]),
    operator: requireRole(["operator"]),
    either: requireRole(["operator", "buyer"]),
    identify: principal,
    async bootstrap(req) {
      const current = now();
      if (current - windowStart >= windowMs) { windowStart = current; attempts = 0; }
      if (++attempts > limit) return "limited";
      const body = req.body as unknown;
      if (typeof body !== "object" || body === null || Array.isArray(body) || Object.keys(body).length !== 1
          || !("code" in body) || typeof body.code !== "string" || !sameDigest(body.code, config.operatorBootstrapCode)) return "invalid";
      const token = `f402_session_${randomBytes(32).toString("hex")}`;
      await pool.query("INSERT INTO app.local_sessions (token_hash, role, expires_at) VALUES ($1, 'operator', $2)", [digest(token), new Date(current + ttl)]);
      return { token, maxAgeSeconds: Math.floor(ttl / 1000) };
    },
    async revoke(req) {
      const token = cookie(req);
      if (token) await pool.query("DELETE FROM app.local_sessions WHERE token_hash = $1 AND role = 'operator'", [digest(token)]);
    },
  };
}
