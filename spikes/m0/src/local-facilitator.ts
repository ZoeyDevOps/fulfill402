import express from "express";
import { x402Facilitator } from "@x402/core/facilitator";
import type { Network, PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { ExactEvmScheme } from "@x402/evm/exact/facilitator";
import type { StubChain } from "./chain-stub.ts";
import { listen } from "./http-util.ts";

/**
 * Loopback HTTP facilitator that wraps the official x402Facilitator and the
 * official exact EVM facilitator scheme. It exists so the resource server can
 * use the real HTTPFacilitatorClient wire path (/supported, /verify, /settle)
 * while chain access is the StubChain. It is a stand-in for the public
 * x402.org facilitator, which this environment cannot reach.
 */
export interface LocalFacilitator {
  url: string;
  requests: string[];
  /** Delay before answering /settle, to provoke client-side timeouts. */
  settleDelayMs: number;
  /** Observes state at the moment a /settle request arrives, before settling. */
  onSettleRequest: ((payload: PaymentPayload) => Promise<void>) | undefined;
  close(): Promise<void>;
}

export async function startLocalFacilitator(
  chain: StubChain,
  networks: Network[],
): Promise<LocalFacilitator> {
  const facilitator = new x402Facilitator().register(networks, new ExactEvmScheme(chain));
  const app = express();
  app.use(express.json());

  const state: LocalFacilitator = {
    url: "",
    requests: [],
    settleDelayMs: 0,
    onSettleRequest: undefined,
    close: async () => {},
  };

  app.get("/supported", (_req, res) => {
    state.requests.push("supported");
    res.json(facilitator.getSupported());
  });

  app.post("/verify", async (req, res) => {
    state.requests.push("verify");
    const { paymentPayload, paymentRequirements } = req.body as {
      paymentPayload: PaymentPayload;
      paymentRequirements: PaymentRequirements;
    };
    res.json(await facilitator.verify(paymentPayload, paymentRequirements));
  });

  app.post("/settle", async (req, res) => {
    state.requests.push("settle");
    const { paymentPayload, paymentRequirements } = req.body as {
      paymentPayload: PaymentPayload;
      paymentRequirements: PaymentRequirements;
    };
    await state.onSettleRequest?.(paymentPayload);
    // Settle first, then delay the answer: a client timeout during the delay
    // models "the facilitator completed settlement but the response was lost".
    const result = await facilitator.settle(paymentPayload, paymentRequirements);
    if (state.settleDelayMs > 0) {
      await new Promise(resolve => setTimeout(resolve, state.settleDelayMs));
    }
    if (!res.destroyed) {
      res.json(result);
    }
  });

  const running = await listen(app);
  state.url = running.url;
  state.close = running.close;
  return state;
}
