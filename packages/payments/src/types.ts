import type { PaymentPayload, PaymentRequired } from "@x402/core/types";
import type { PaymentMode, PaymentQuote } from "@fulfill402/contracts";

/** The server persists this binding, not the reusable payload. */
export interface AuthorizationBinding {
  mode: PaymentMode;
  network: string;
  asset: string;
  payer: string;
  nonce: string;
  digest: string;
  validAfter: string;
  validBefore: string;
}
export interface Authorization extends AuthorizationBinding {
  /** Request-local only; never put this field in a row, public response, event or log. */
  payload: PaymentPayload;
}
export type SettlementOutcome =
  | { state: "settled"; simulatedReceiptId?: string; txHash?: string; receiptBlockHash?: string }
  | { state: "unresolved"; code: string; txHash?: string };

export interface PaymentAdapter {
  readonly mode: PaymentMode;
  challenge(quote: PaymentQuote): PaymentRequired;
  decode(header: string, quote: PaymentQuote, expectedPayer: string): Authorization;
  verify(auth: Authorization, quote: PaymentQuote): Promise<boolean>;
  settle(auth: Authorization, quote: PaymentQuote): Promise<SettlementOutcome>;
  reconcile(binding: AuthorizationBinding, quote: PaymentQuote): Promise<SettlementOutcome>;
}
