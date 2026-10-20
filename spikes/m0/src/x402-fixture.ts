import { x402Client, x402HTTPClient } from "@x402/core/client";
import { HTTPFacilitatorClient } from "@x402/core/http";
import { x402ResourceServer } from "@x402/core/server";
import type { PaymentRequirements } from "@x402/core/types";
import { toClientEvmSigner } from "@x402/evm";
import { ExactEvmScheme as ExactEvmClientScheme } from "@x402/evm/exact/client";
import { ExactEvmScheme as ExactEvmServerScheme } from "@x402/evm/exact/server";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { StubChain } from "./chain-stub.ts";
import {
  BASE_SEPOLIA,
  BASE_SEPOLIA_USDC,
  MAX_TIMEOUT_SECONDS,
  PRICE_ATOMIC,
  USDC_EIP712_DOMAIN,
} from "./constants.ts";
import { startLocalFacilitator, type LocalFacilitator } from "./local-facilitator.ts";

/**
 * A buyer with a throwaway in-memory key. The key never leaves this closure,
 * is never logged, and is discarded with the process. It holds no funds.
 */
export interface Buyer {
  address: `0x${string}`;
  client: x402Client;
  http: x402HTTPClient;
  authorizationsCreated(): number;
}

export function createBuyer(): Buyer {
  const account = privateKeyToAccount(generatePrivateKey());
  const client = new x402Client().register(
    BASE_SEPOLIA,
    new ExactEvmClientScheme(toClientEvmSigner(account)),
  );
  let created = 0;
  client.onAfterPaymentCreation(async () => {
    created += 1;
  });
  return {
    address: account.address,
    client,
    http: new x402HTTPClient(client),
    authorizationsCreated: () => created,
  };
}

export function throwawayAddress(): `0x${string}` {
  return privateKeyToAccount(generatePrivateKey()).address;
}

export interface X402Fixture {
  chain: StubChain;
  facilitator: LocalFacilitator;
  server: x402ResourceServer;
  hookLog: string[];
  seller: `0x${string}`;
  requirements: PaymentRequirements;
  close(): Promise<void>;
}

/**
 * Official resource server -> official HTTPFacilitatorClient -> loopback
 * facilitator (official x402Facilitator + exact EVM facilitator) -> StubChain.
 */
export async function createX402Fixture(
  options: { facilitatorTimeoutMs?: number } = {},
): Promise<X402Fixture> {
  const chain = new StubChain(BASE_SEPOLIA_USDC, throwawayAddress());
  const facilitator = await startLocalFacilitator(chain, [BASE_SEPOLIA]);
  const server = new x402ResourceServer(
    new HTTPFacilitatorClient({
      url: facilitator.url,
      timeoutMs: options.facilitatorTimeoutMs ?? 2_000,
    }),
  ).register(BASE_SEPOLIA, new ExactEvmServerScheme());

  const hookLog: string[] = [];
  server
    .onBeforeVerify(async () => void hookLog.push("beforeVerify"))
    .onAfterVerify(async () => void hookLog.push("afterVerify"))
    .onBeforeSettle(async () => void hookLog.push("beforeSettle"))
    .onAfterSettle(async () => void hookLog.push("afterSettle"))
    .onSettleFailure(async () => void hookLog.push("settleFailure"));

  await server.initialize();

  const seller = throwawayAddress();
  const [requirements] = await server.buildPaymentRequirements({
    scheme: "exact",
    network: BASE_SEPOLIA,
    payTo: seller,
    price: { amount: PRICE_ATOMIC, asset: BASE_SEPOLIA_USDC, extra: { ...USDC_EIP712_DOMAIN } },
    maxTimeoutSeconds: MAX_TIMEOUT_SECONDS,
  });
  if (!requirements) throw new Error("no payment requirements built");

  return {
    chain,
    facilitator,
    server,
    hookLog,
    seller,
    requirements,
    close: () => facilitator.close(),
  };
}
