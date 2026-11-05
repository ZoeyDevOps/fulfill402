import { SafeError } from "@fulfill402/contracts";
import type { ChainLog, ChainReader, ChainReceipt } from "./chain-evidence.ts";

/** First four bytes of keccak256("authorizationState(address,bytes32)") (EIP-3009); checked against viem in tests. */
export const AUTHORIZATION_STATE_SELECTOR = "0xe94a0102";

export interface RpcReaderOptions {
  /** The private endpoint. It is never logged, returned, or placed in an error, event or evidence file. */
  url: string;
  /** Longest wait for one HTTP request. */
  timeoutMs?: number;
  /** Requests per read, including the first; the read fails after the last one. */
  attempts?: number;
  /** Delay before the first retry; doubled for each further retry and capped by maxBackoffMs. */
  backoffMs?: number;
  maxBackoffMs?: number;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export const DEFAULT_RPC_LIMITS = { timeoutMs: 5000, attempts: 3, backoffMs: 250, maxBackoffMs: 2000 } as const;

/** Validates a private RPC endpoint read from a secret file. The error names the variable, never the value. */
export function parseRpcEndpoint(raw: string, variable: string): string {
  const value = raw.trim();
  let url: URL | undefined;
  try {
    url = new URL(value);
  } catch {
    url = undefined;
  }
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) throw new SafeError("invalid_config", `the ${variable} configuration is invalid`);
  return value;
}

const QUANTITY = /^0x[0-9a-fA-F]{1,64}$/;
const HASH = /^0x[0-9a-fA-F]{64}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

function malformed(): never {
  throw new SafeError("internal", "the RPC endpoint returned a malformed value");
}
function quantity(value: unknown): bigint {
  return typeof value === "string" && QUANTITY.test(value) ? BigInt(value) : malformed();
}
function hash(value: unknown): string {
  return typeof value === "string" && HASH.test(value) ? value.toLowerCase() : malformed();
}
const hex = (value: bigint): string => `0x${value.toString(16)}`;

function parseLog(value: unknown): ChainLog {
  if (typeof value !== "object" || value === null) malformed();
  const log = value as Record<string, unknown>;
  if (typeof log["address"] !== "string" || !ADDRESS.test(log["address"])) malformed();
  if (!Array.isArray(log["topics"]) || log["topics"].length > 4) malformed();
  if (typeof log["data"] !== "string" || !/^0x[0-9a-fA-F]*$/.test(log["data"])) malformed();
  return {
    address: log["address"].toLowerCase(),
    topics: log["topics"].map(hash),
    data: log["data"].toLowerCase(),
    blockNumber: quantity(log["blockNumber"]),
    blockHash: hash(log["blockHash"]),
    transactionHash: hash(log["transactionHash"]),
    removed: log["removed"] === true,
  };
}

/**
 * A read-only JSON-RPC ChainReader. Every read is one POST with its own timeout; a failed or
 * malformed answer is retried with a capped exponential backoff, a bounded number of times, then
 * reported as a safe error that names neither the endpoint nor the request. Callers bound the
 * block ranges; nothing here writes to the chain or signs anything.
 */
export function createRpcChainReader(options: RpcReaderOptions): ChainReader {
  const timeoutMs = options.timeoutMs ?? DEFAULT_RPC_LIMITS.timeoutMs;
  const attempts = Math.max(1, options.attempts ?? DEFAULT_RPC_LIMITS.attempts);
  const backoffMs = options.backoffMs ?? DEFAULT_RPC_LIMITS.backoffMs;
  const maxBackoffMs = options.maxBackoffMs ?? DEFAULT_RPC_LIMITS.maxBackoffMs;
  const doFetch = options.fetch ?? fetch;
  const sleep = options.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
  let id = 0;

  async function call<T>(method: string, params: unknown[], parse: (result: unknown) => T): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
      if (attempt > 0) await sleep(Math.min(maxBackoffMs, backoffMs * 2 ** (attempt - 1)));
      try {
        id += 1;
        const response = await doFetch(options.url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
          redirect: "error",
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!response.ok) throw new SafeError("internal", "the RPC endpoint refused the read");
        const body = (await response.json()) as { result?: unknown; error?: unknown };
        if (body.error !== undefined && body.error !== null) throw new SafeError("internal", "the RPC endpoint returned an error");
        return parse(body.result);
      } catch {
        if (attempt + 1 >= attempts) throw new SafeError("internal", `the ${method} read failed after ${attempts} attempt(s)`);
      }
    }
  }

  async function block(blockNumber: bigint): Promise<{ hash: string; timestamp: bigint } | null> {
    return call("eth_getBlockByNumber", [hex(blockNumber), false], result => {
      if (result === null) return null;
      if (typeof result !== "object") malformed();
      const value = result as Record<string, unknown>;
      return { hash: hash(value["hash"]), timestamp: quantity(value["timestamp"]) };
    });
  }

  return {
    chainId: () => call("eth_chainId", [], quantity),
    latestBlock: () => call("eth_blockNumber", [], quantity),
    receipt: txHash =>
      call("eth_getTransactionReceipt", [txHash], (result): ChainReceipt | null => {
        if (result === null) return null;
        if (typeof result !== "object") malformed();
        const value = result as Record<string, unknown>;
        if (!Array.isArray(value["logs"])) malformed();
        return {
          transactionHash: hash(value["transactionHash"]),
          status: quantity(value["status"]) === 1n ? "success" : "reverted",
          blockNumber: quantity(value["blockNumber"]),
          blockHash: hash(value["blockHash"]),
          logs: value["logs"].map(parseLog),
        };
      }),
    canonicalBlockHash: async blockNumber => (await block(blockNumber))?.hash ?? null,
    blockTimestamp: async blockNumber => {
      const found = await block(blockNumber);
      if (!found) throw new SafeError("internal", "the block is not available");
      return found.timestamp;
    },
    logs: query =>
      call("eth_getLogs", [{
        address: query.address,
        topics: [query.topic0, query.topic1, query.topic2],
        fromBlock: hex(query.fromBlock),
        toBlock: hex(query.toBlock),
      }], result => (Array.isArray(result) ? result.map(parseLog) : malformed())),
    nonceUsed: (asset, payer, nonce) =>
      call("eth_call", [{
        to: asset,
        data: `${AUTHORIZATION_STATE_SELECTOR}${payer.slice(2).toLowerCase().padStart(64, "0")}${nonce.slice(2).toLowerCase()}`,
      }, "latest"], result => quantity(result) !== 0n),
  };
}
