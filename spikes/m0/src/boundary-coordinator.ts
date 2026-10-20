import { createHash, randomBytes } from "node:crypto";
import express, { type NextFunction, type Request, type Response } from "express";
import type { Pool, PoolClient } from "pg";
import {
  decodePaymentSignatureHeader,
  encodePaymentRequiredHeader,
  encodePaymentResponseHeader,
} from "@x402/core/http";
import type { x402ResourceServer } from "@x402/core/server";
import type { PaymentPayload, PaymentRequirements, SettleResponse } from "@x402/core/types";

/**
 * M0 payment-boundary spike. Not the M2 implementation: it proves where the
 * application must sit around the official SDK calls.
 *
 *   buyer credential                     (before any order lookup; orders are scoped to it)
 *   verifyPayment()                      (facilitator /verify; no state change)
 *   T2: bind authorization + SUBMITTING  (committed before any settle)
 *   settlePayment()                      (facilitator /settle; outside any transaction)
 *   T3: SETTLED + QUEUED + outbox row    (only on a confirmed settle response)
 *   anything else after dispatch -> UNRESOLVED, nothing admitted, no new challenge
 */
export const BOUNDARY_SCHEMA_SQL = `
DROP SCHEMA IF EXISTS m0_boundary CASCADE;
CREATE SCHEMA m0_boundary;
CREATE TABLE m0_boundary.buyer_credentials (
  token_sha256 text PRIMARY KEY,
  buyer_id text NOT NULL
);
CREATE TABLE m0_boundary.orders (
  id uuid PRIMARY KEY,
  buyer_id text NOT NULL,
  payer text NOT NULL,
  state text NOT NULL CHECK (state IN
    ('AWAITING_PAYMENT', 'PAYMENT_PENDING', 'PAYMENT_UNRESOLVED', 'QUEUED')),
  requirements jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE m0_boundary.payments (
  id bigserial PRIMARY KEY,
  order_id uuid NOT NULL UNIQUE REFERENCES m0_boundary.orders (id),
  network text NOT NULL,
  asset text NOT NULL,
  payer text NOT NULL,
  nonce text NOT NULL,
  pay_to text NOT NULL,
  amount_atomic numeric(78, 0) NOT NULL,
  valid_before bigint NOT NULL,
  fingerprint text NOT NULL,
  state text NOT NULL CHECK (state IN ('SUBMITTING', 'SETTLED', 'UNRESOLVED')),
  tx_hash text,
  error_code text,
  dispatch_started_at timestamptz NOT NULL DEFAULT now(),
  confirmed_at timestamptz,
  UNIQUE (network, asset, payer, nonce)
);
CREATE TABLE m0_boundary.admission_outbox (
  order_id uuid PRIMARY KEY REFERENCES m0_boundary.orders (id),
  created_at timestamptz NOT NULL DEFAULT now()
);
`;

type Authorization = {
  from: string;
  to: string;
  value: string;
  validAfter: string;
  validBefore: string;
  nonce: string;
};

interface Identity {
  network: string;
  asset: string;
  payer: string;
  nonce: string;
}

export interface Faults {
  /** Abort the request after the binding commits and before settle is dispatched. */
  crashAfterBinding: boolean;
  /** Destroy the connection after the admission transaction commits. */
  dropAfterAdmission: boolean;
  /** Named checkpoint after verify, before the binding transaction (test barrier). */
  beforeBinding: (() => Promise<void>) | undefined;
}

export interface Coordinator {
  app: express.Express;
  lifecycle: string[];
  faults: Faults;
  /** Order-row reads by the purchase route; lets tests show rejected requests never reached one. */
  counters: { orderLookups: number };
}

/**
 * Spike-level stand-in for the lab:init buyer credential (docs/05). A bearer
 * token is issued once, only its SHA-256 is stored, and it maps to one buyer
 * principal. The prefix makes the format recognizable to the evidence guard.
 * The session/role system itself belongs to a later milestone.
 */
export const BUYER_TOKEN_PREFIX = "f402_buyer_";
const BUYER_TOKEN = /^f402_buyer_[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The auth scheme is case-insensitive (RFC 7235); the token is matched exactly. */
function bearerToken(header: string | undefined): string | undefined {
  const [scheme, token, ...rest] = (header ?? "").split(" ");
  if (scheme?.toLowerCase() !== "bearer" || rest.length > 0 || !token) return undefined;
  return BUYER_TOKEN.test(token) ? token : undefined;
}

function tokenDigest(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export async function issueBuyerCredential(pool: Pool, buyerId: string): Promise<string> {
  const token = `${BUYER_TOKEN_PREFIX}${randomBytes(32).toString("hex")}`;
  await pool.query(
    "INSERT INTO m0_boundary.buyer_credentials (token_sha256, buyer_id) VALUES ($1, $2)",
    [tokenDigest(token), buyerId],
  );
  return token;
}

function identityOf(payload: PaymentPayload, requirements: PaymentRequirements): Identity {
  const auth = (payload.payload as { authorization: Authorization }).authorization;
  return {
    network: requirements.network,
    asset: requirements.asset.toLowerCase(),
    payer: auth.from.toLowerCase(),
    nonce: auth.nonce.toLowerCase(),
  };
}

// A digest of the signed fields and signature. It identifies "the same
// authorization" on resubmission without storing a reusable signature.
function fingerprintOf(payload: PaymentPayload): string {
  const { authorization, signature } = payload.payload as {
    authorization: Authorization;
    signature: string;
  };
  const canonical = JSON.stringify([
    authorization.from.toLowerCase(),
    authorization.to.toLowerCase(),
    authorization.value,
    authorization.validAfter,
    authorization.validBefore,
    authorization.nonce.toLowerCase(),
    signature.toLowerCase(),
  ]);
  return createHash("sha256").update(canonical).digest("hex");
}

async function inTransaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export function createCoordinator(pool: Pool, server: x402ResourceServer): Coordinator {
  const lifecycle: string[] = [];
  const faults: Faults = { crashAfterBinding: false, dropAfterAdmission: false, beforeBinding: undefined };
  const counters = { orderLookups: 0 };
  const app = express();

  // Runs before the route touches orders, so an unauthenticated caller learns
  // nothing about which orders exist and gets no challenge, status, or receipt.
  // The digest lookup compares SHA-256 values, not the token itself.
  async function requireBuyer(req: Request, res: Response, next: NextFunction): Promise<void> {
    const token = bearerToken(req.header("authorization"));
    let buyerId: string | undefined;
    if (token) {
      const { rows } = await pool.query(
        "SELECT buyer_id FROM m0_boundary.buyer_credentials WHERE token_sha256 = $1",
        [tokenDigest(token)],
      );
      buyerId = rows[0]?.buyer_id;
    }
    if (!buyerId) {
      lifecycle.push("rejected:unauthorized");
      res.status(401).set("WWW-Authenticate", "Bearer").json({ error: "unauthorized" });
      return;
    }
    res.locals.buyerId = buyerId;
    next();
  }

  // Another buyer's order is reported exactly like a missing one.
  async function loadOrder(orderId: string, buyerId: string) {
    if (!UUID.test(orderId)) return undefined;
    counters.orderLookups += 1;
    const { rows } = await pool.query(
      "SELECT id, payer, state, requirements FROM m0_boundary.orders WHERE id = $1 AND buyer_id = $2",
      [orderId, buyerId],
    );
    return rows[0] as
      | { id: string; payer: string; state: string; requirements: PaymentRequirements }
      | undefined;
  }

  async function sendStatus(res: Response, orderId: string): Promise<void> {
    const { rows } = await pool.query(
      `SELECT o.state AS order_state, p.state AS payment_state, p.tx_hash, p.payer, p.network
         FROM m0_boundary.orders o LEFT JOIN m0_boundary.payments p ON p.order_id = o.id
        WHERE o.id = $1`,
      [orderId],
    );
    const row = rows[0];
    if (row.payment_state === "SETTLED") {
      const receipt: SettleResponse = {
        success: true,
        transaction: row.tx_hash,
        network: row.network,
        payer: row.payer,
      };
      res.set("PAYMENT-RESPONSE", encodePaymentResponseHeader(receipt));
    }
    lifecycle.push(`response:${row.payment_state ?? "NONE"}`);
    res.status(202).json({ orderId, paymentState: row.payment_state, orderState: row.order_state });
  }

  app.post("/orders/:id/purchase", requireBuyer, async (req, res) => {
    const order = await loadOrder(req.params.id as string, res.locals.buyerId as string);
    if (!order) {
      res.status(404).json({ error: "not_found" });
      return;
    }

    const header = req.header("PAYMENT-SIGNATURE");
    if (!header) {
      if (order.state !== "AWAITING_PAYMENT") {
        // An order that already has a payment never gets a fresh challenge.
        await sendStatus(res, order.id);
        return;
      }
      const challenge = await server.createPaymentRequiredResponse(
        [order.requirements],
        { url: `/orders/${order.id}/purchase`, description: "Fulfill402 M0 spike", mimeType: "application/json" },
        "Payment required",
      );
      lifecycle.push("challenge_issued");
      res.status(402).set("PAYMENT-REQUIRED", encodePaymentRequiredHeader(challenge)).json({});
      return;
    }

    let payload: PaymentPayload;
    try {
      payload = decodePaymentSignatureHeader(header);
    } catch {
      res.status(400).json({ error: "invalid_request" });
      return;
    }
    const requirements = server.findMatchingRequirements([order.requirements], payload);
    if (!requirements) {
      res.status(400).json({ error: "payment_policy_rejected" });
      return;
    }
    const identity = identityOf(payload, requirements);
    const fingerprint = fingerprintOf(payload);
    // The claimed payer must be this order's expected wallet before any lookup
    // or facilitator call, so a buyer cannot probe other buyers' bindings.
    // verifyPayment below still checks the signed payer for unbound payloads.
    if (identity.payer !== order.payer) {
      lifecycle.push("rejected:unexpected_payer");
      res.status(403).json({ error: "unexpected_payer" });
      return;
    }

    // A resubmitted authorization is recognized before verify: once settled its
    // nonce is consumed, so facilitator verification would fail on recovery.
    const existing = await pool.query(
      `SELECT order_id, fingerprint FROM m0_boundary.payments
        WHERE network = $1 AND asset = $2 AND payer = $3 AND nonce = $4`,
      [identity.network, identity.asset, identity.payer, identity.nonce],
    );
    if (existing.rows[0]) {
      const bound = existing.rows[0] as { order_id: string; fingerprint: string };
      if (bound.order_id !== order.id || bound.fingerprint !== fingerprint) {
        lifecycle.push("rejected:authorization_bound_elsewhere");
        res.status(409).json({ error: "authorization_bound_elsewhere" });
        return;
      }
      lifecycle.push("recovered_existing_binding");
      await sendStatus(res, order.id);
      return;
    }

    const verified = await server.verifyPayment(payload, requirements);
    if (!verified.isValid) {
      lifecycle.push("rejected:verify");
      res.status(402).json({ error: "payment_rejected", reason: verified.invalidReason });
      return;
    }
    if (verified.payer?.toLowerCase() !== order.payer) {
      res.status(403).json({ error: "unexpected_payer" });
      return;
    }
    lifecycle.push("verified");
    await faults.beforeBinding?.();

    const auth = (payload.payload as { authorization: Authorization }).authorization;
    const bound = await inTransaction(pool, async client => {
      const locked = await client.query(
        "SELECT state FROM m0_boundary.orders WHERE id = $1 FOR UPDATE",
        [order.id],
      );
      if (locked.rows[0].state !== "AWAITING_PAYMENT") return false;
      await client.query(
        `INSERT INTO m0_boundary.payments
           (order_id, network, asset, payer, nonce, pay_to, amount_atomic, valid_before, fingerprint, state)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'SUBMITTING')`,
        [
          order.id,
          identity.network,
          identity.asset,
          identity.payer,
          identity.nonce,
          auth.to.toLowerCase(),
          auth.value,
          auth.validBefore,
          fingerprint,
        ],
      );
      await client.query("UPDATE m0_boundary.orders SET state = 'PAYMENT_PENDING' WHERE id = $1", [order.id]);
      return true;
    }).catch(error => {
      if ((error as { code?: string }).code === "23505") return false;
      throw error;
    });
    if (!bound) {
      // A concurrent request bound first. Report whatever that request recorded.
      lifecycle.push("lost_binding_race");
      const winner = await pool.query(
        "SELECT order_id, fingerprint FROM m0_boundary.payments WHERE order_id = $1",
        [order.id],
      );
      if (winner.rows[0]?.fingerprint !== fingerprint) {
        res.status(409).json({ error: "order_has_other_payment" });
        return;
      }
      await sendStatus(res, order.id);
      return;
    }
    lifecycle.push("binding_committed");

    if (faults.crashAfterBinding) {
      lifecycle.push("fault:crash_after_binding");
      res.socket?.destroy();
      return;
    }

    let settled: SettleResponse | undefined;
    let errorCode: string;
    lifecycle.push("settle_dispatched");
    try {
      settled = await server.settlePayment(payload, requirements);
      errorCode = settled.success ? "" : (settled.errorReason ?? "settle_failed");
    } catch (error) {
      errorCode = (error as Error).name;
    }

    if (settled?.success) {
      lifecycle.push("settle_confirmed");
      await inTransaction(pool, async client => {
        await client.query("SELECT 1 FROM m0_boundary.orders WHERE id = $1 FOR UPDATE", [order.id]);
        const updated = await client.query(
          `UPDATE m0_boundary.payments SET state = 'SETTLED', tx_hash = $2, confirmed_at = now()
            WHERE order_id = $1 AND state = 'SUBMITTING'`,
          [order.id, settled.transaction],
        );
        if (updated.rowCount !== 1) throw new Error("payment was not SUBMITTING");
        await client.query("UPDATE m0_boundary.orders SET state = 'QUEUED' WHERE id = $1", [order.id]);
        await client.query("INSERT INTO m0_boundary.admission_outbox (order_id) VALUES ($1)", [order.id]);
      });
      lifecycle.push("admission_committed");
      if (faults.dropAfterAdmission) {
        lifecycle.push("fault:drop_after_admission");
        res.socket?.destroy();
        return;
      }
      await sendStatus(res, order.id);
      return;
    }

    // No confirmed settlement: keep any broadcast hash for reconciliation and
    // admit nothing. A missing or failed answer is not proof of non-payment.
    lifecycle.push("settle_unresolved");
    await inTransaction(pool, async client => {
      await client.query("SELECT 1 FROM m0_boundary.orders WHERE id = $1 FOR UPDATE", [order.id]);
      await client.query(
        `UPDATE m0_boundary.payments SET state = 'UNRESOLVED', tx_hash = NULLIF($2, ''), error_code = $3
          WHERE order_id = $1 AND state = 'SUBMITTING'`,
        [order.id, settled?.transaction ?? "", errorCode],
      );
      await client.query("UPDATE m0_boundary.orders SET state = 'PAYMENT_UNRESOLVED' WHERE id = $1", [order.id]);
    });
    await sendStatus(res, order.id);
  });

  // Express's default handler returns stack traces outside production. Client
  // errors raised before the route (for example malformed percent-encoding in
  // the path, which fails during routing) keep a 4xx status.
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const status = (error as { status?: unknown }).status;
    if (typeof status === "number" && status >= 400 && status < 500) {
      res.status(400).json({ error: "invalid_request" });
      return;
    }
    res.status(500).json({ error: "internal" });
  });

  return { app, lifecycle, faults, counters };
}
