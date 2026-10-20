import type { FacilitatorEvmSigner } from "@x402/evm";
import {
  encodeAbiParameters,
  encodeEventTopics,
  getAddress,
  isAddressEqual,
  parseAbiItem,
  verifyTypedData,
  type Log,
} from "viem";

/**
 * STUBBED CHAIN BOUNDARY — not chain evidence.
 *
 * Implements the official FacilitatorEvmSigner interface so the unmodified
 * @x402/evm facilitator code (signature recovery, requirement checks,
 * receipt/Transfer-event validation) runs without RPC access. Chain state is
 * a local set of consumed EIP-3009 nonces; transaction hashes are synthetic,
 * zero-padded values that are never a real Base Sepolia transaction.
 */
export type SettleMode = "confirm" | "receipt-timeout" | "broadcast-throws";

type Hex = `0x${string}`;

const transferEvent = parseAbiItem(
  "event Transfer(address indexed from, address indexed to, uint256 value)",
);

function authorizationKey(from: unknown, nonce: unknown): string {
  return `${String(from).toLowerCase()}:${String(nonce).toLowerCase()}`;
}

export class StubChain implements FacilitatorEvmSigner {
  readonly calls: string[] = [];
  settleMode: SettleMode = "confirm";
  private readonly asset: Hex;
  private readonly facilitatorAddress: Hex;
  private readonly consumed = new Set<string>();
  private readonly broadcasts = new Map<Hex, { from: Hex; to: Hex; value: bigint }>();
  private txCounter = 0;

  constructor(asset: string, facilitatorAddress: Hex) {
    this.asset = getAddress(asset);
    this.facilitatorAddress = facilitatorAddress;
  }

  getAddresses(): readonly Hex[] {
    return [this.facilitatorAddress];
  }

  async getCode({ address }: { address: Hex }): Promise<Hex | undefined> {
    this.calls.push("getCode");
    // The asset is a contract; every payer in these spikes is an EOA.
    return isAddressEqual(address, this.asset) ? "0x6080" : undefined;
  }

  async readContract(args: {
    address: Hex;
    abi: readonly unknown[];
    functionName: string;
    args?: readonly unknown[];
  }): Promise<unknown> {
    this.calls.push(`readContract:${args.functionName}`);
    if (args.functionName === "transferWithAuthorization") {
      const [from, , , , , nonce] = args.args ?? [];
      if (this.consumed.has(authorizationKey(from, nonce))) {
        throw new Error("FiatTokenV2: authorization is used or canceled");
      }
      return undefined;
    }
    throw new Error(`stub chain: unsupported read ${args.functionName}`);
  }

  async verifyTypedData(args: {
    address: Hex;
    domain: Record<string, unknown>;
    types: Record<string, unknown>;
    primaryType: string;
    message: Record<string, unknown>;
    signature: Hex;
  }): Promise<boolean> {
    this.calls.push("verifyTypedData");
    return verifyTypedData(args as Parameters<typeof verifyTypedData>[0]);
  }

  async writeContract(args: {
    address: Hex;
    abi: readonly unknown[];
    functionName: string;
    args: readonly unknown[];
  }): Promise<Hex> {
    this.calls.push(`writeContract:${args.functionName}`);
    if (this.settleMode === "broadcast-throws") {
      throw new Error("stub chain: transport failure before broadcast acknowledgement");
    }
    const [from, to, value, , , nonce] = args.args;
    const key = authorizationKey(from, nonce);
    if (this.consumed.has(key)) {
      throw new Error("FiatTokenV2: authorization is used or canceled");
    }
    this.consumed.add(key);
    this.txCounter += 1;
    const hash = `0x${this.txCounter.toString(16).padStart(64, "0")}` as Hex;
    this.broadcasts.set(hash, { from: from as Hex, to: to as Hex, value: value as bigint });
    return hash;
  }

  async sendTransaction(): Promise<Hex> {
    throw new Error("stub chain: sendTransaction is not expected for EOA payers");
  }

  async waitForTransactionReceipt({ hash }: { hash: Hex; timeout?: number }) {
    this.calls.push("waitForTransactionReceipt");
    if (this.settleMode === "receipt-timeout") {
      throw new Error("stub chain: timed out while waiting for transaction receipt");
    }
    const transfer = this.broadcasts.get(hash);
    if (!transfer) {
      throw new Error("stub chain: unknown transaction");
    }
    const log = {
      address: this.asset,
      topics: encodeEventTopics({
        abi: [transferEvent],
        eventName: "Transfer",
        args: { from: transfer.from, to: transfer.to },
      }),
      data: encodeAbiParameters([{ type: "uint256" }], [transfer.value]),
      blockHash: null,
      blockNumber: null,
      logIndex: null,
      transactionHash: hash,
      transactionIndex: null,
      removed: false,
    } as unknown as Log;
    return { status: "success", logs: [log] };
  }

  isConsumed(from: string, nonce: string): boolean {
    return this.consumed.has(authorizationKey(from, nonce));
  }

  count(prefix: string): number {
    return this.calls.filter(call => call.startsWith(prefix)).length;
  }
}
