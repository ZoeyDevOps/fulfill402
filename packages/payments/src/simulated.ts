import { randomBytes } from "node:crypto";
import type pg from "pg";
import { SafeError, type PaymentQuote } from "@fulfill402/contracts";
import { authorizationWindowValid, createChallenge, decodeAuthorization } from "./policy.ts";
import type { Authorization, AuthorizationBinding, PaymentAdapter, SettlementOutcome } from "./types.ts";

function assertMode(quote: PaymentQuote, auth?: AuthorizationBinding): void {
  if (quote.mode !== "simulated" || (auth && auth.mode !== "simulated")) {
    throw new SafeError("unsupported_profile", "the simulator only accepts simulated payments");
  }
  if (auth && (auth.network !== quote.network || auth.asset !== quote.asset)) {
    throw new SafeError("payment_policy_rejected", "payment identity differs from its immutable quote");
  }
}

/** Its write commits independently, representing the external-success/local-admission gap. */
export function createSimulatedAdapter(pool: pg.Pool): PaymentAdapter {
  async function observed(auth: AuthorizationBinding, quote: PaymentQuote): Promise<SettlementOutcome> {
    assertMode(quote, auth);
    const result = await pool.query<{ simulated_receipt_id: string; pay_to: string; amount_atomic: string }>(
      `SELECT simulated_receipt_id, pay_to, amount_atomic::text FROM app.simulated_settlements
       WHERE network=$1 AND asset=$2 AND payer=$3 AND nonce=$4`, [auth.network, auth.asset, auth.payer, auth.nonce]);
    const row = result.rows[0];
    if (!row) return { state: "unresolved", code: "settlement_not_observed" };
    if (row.pay_to !== quote.payTo || row.amount_atomic !== quote.amountAtomic) {
      return { state: "unresolved", code: "settlement_evidence_mismatch" };
    }
    return { state: "settled", simulatedReceiptId: row.simulated_receipt_id };
  }
  return {
    mode: "simulated",
    challenge(quote) { assertMode(quote); return createChallenge(quote); },
    decode(header, quote, expectedPayer) { assertMode(quote); return decodeAuthorization(header, quote, expectedPayer); },
    async verify(auth: Authorization, quote: PaymentQuote) {
      assertMode(quote, auth);
      return authorizationWindowValid(auth, quote);
    },
    async settle(auth, quote) {
      assertMode(quote, auth);
      const previous = await observed(auth, quote);
      if (previous.state === "settled") return previous;
      if (!authorizationWindowValid(auth, quote)) return { state: "unresolved", code: "authorization_window_invalid" };
      await pool.query(`INSERT INTO app.simulated_settlements
        (network,asset,payer,nonce,simulated_receipt_id,pay_to,amount_atomic) VALUES ($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT (network,asset,payer,nonce) DO NOTHING`,
      [auth.network, auth.asset, auth.payer, auth.nonce, `sim_${randomBytes(16).toString("hex")}`, quote.payTo, quote.amountAtomic]);
      return observed(auth, quote);
    },
    reconcile: observed,
  };
}
