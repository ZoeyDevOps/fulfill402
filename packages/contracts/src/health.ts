import { z } from "zod";
import { MILESTONE, PAYMENT_MODES, SIMULATED_PAYMENTS_LABEL } from "./constants.ts";

/**
 * GET /api/health. A loopback probe and the dashboard's status source: service state, payment mode
 * and what this build cannot do yet. It carries no secrets, identifiers or connection details.
 */
export const healthResponseSchema = z
  .object({
    service: z.literal("fulfill402-api"),
    status: z.enum(["ready", "unavailable"]),
    milestone: z.literal(MILESTONE),
    paymentMode: z.enum(PAYMENT_MODES),
    paymentsLabel: z.literal(SIMULATED_PAYMENTS_LABEL),
    capabilities: z
      .object({
        purchases: z.enum(["not_implemented", "simulated_admission"]),
        execution: z.enum(["not_implemented", "durable"]),
      })
      .strict(),
    database: z.enum(["ok", "unreachable"]),
    schema: z
      .object({
        compatible: z.boolean(),
        version: z.number().int().nonnegative().nullable(),
        queue: z.enum(["compatible", "unknown"]),
      })
      .strict(),
    checkedAt: z.iso.datetime(),
  })
  .strict();

export type HealthResponse = z.infer<typeof healthResponseSchema>;

/** Plain-language capability notice shown by the UI and the buyer. */
export const M1_CAPABILITY_NOTICE =
  "Purchases are not implemented in M1: no order, payment authorization, settlement or job can be created yet.";

export const CAPABILITY_NOTICE =
  "This build supports simulated paid admission, durable report execution, settlement reconciliation and authenticated result reads. Funded Base Sepolia payments remain unavailable.";
