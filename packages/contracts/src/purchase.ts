import { z } from "zod";
import { DATASET_VERSION, JOB_TYPE, type PaymentMode } from "./constants.ts";

export const orderInputSchema = z.object({
  runId: z.uuid(),
  jobType: z.literal(JOB_TYPE),
  datasetVersion: z.literal(DATASET_VERSION),
  fixtureHash: z.string().regex(/^[0-9a-f]{64}$/),
}).strict();
export type OrderInput = z.infer<typeof orderInputSchema>;
export const idempotencyKeySchema = z.string().regex(/^[A-Za-z0-9_-]{16,128}$/);

export interface PaymentQuote {
  mode: PaymentMode;
  network: string;
  asset: string;
  payTo: string;
  amountAtomic: string;
  scheme: "exact";
  resourceUrl: string;
  quoteExpiresAt: string;
  confirmationDepth: number;
}

/** Public references and states; reusable authorization material is never returned here. */
export interface OrderStatus {
  orderId: string;
  runId: string;
  mode: PaymentMode;
  paymentState: string | null;
  executionState: string;
  purchaseUrl: string;
  statusUrl: string;
  resultUrl: string;
  quote: PaymentQuote;
  inputHash: string;
}

export const paymentQuoteSchema = z.object({
  mode: z.enum(["simulated", "base-sepolia"]), network: z.string().min(1).max(64),
  asset: z.string().regex(/^0x[0-9a-f]{40}$/), payTo: z.string().regex(/^0x[0-9a-f]{40}$/),
  amountAtomic: z.string().regex(/^[1-9][0-9]{0,77}$/), scheme: z.literal("exact"),
  resourceUrl: z.url().max(512), quoteExpiresAt: z.iso.datetime(), confirmationDepth: z.number().int().min(1).max(64),
}).strict();
export const orderStatusSchema = z.object({
  orderId: z.uuid(), runId: z.uuid(), mode: z.enum(["simulated", "base-sepolia"]),
  paymentState: z.enum(["PREPARED", "SUBMITTING", "SETTLED", "UNRESOLVED", "REJECTED"]).nullable(),
  executionState: z.enum(["AWAITING_PAYMENT", "PAYMENT_PENDING", "PAYMENT_UNRESOLVED", "PAYMENT_REJECTED", "EXPIRED", "QUEUED", "RUNNING", "RETRYING", "COMPLETED", "FAILED"]),
  purchaseUrl: z.url().max(512), statusUrl: z.url().max(512), resultUrl: z.url().max(512),
  quote: paymentQuoteSchema, inputHash: z.string().regex(/^[0-9a-f]{64}$/),
}).strict();
