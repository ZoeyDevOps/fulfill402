import { describe, expect, it } from "vitest";
import { toEventSelector, toFunctionSelector } from "viem";
import {
  AUTHORIZATION_STATE_SELECTOR, AUTHORIZATION_USED_TOPIC, collectChainEvidence, createQuote, createRpcChainReader, parseRpcEndpoint, TRANSFER_TOPIC,
} from "../../src/index.ts";

describe("the configured RPC endpoint", () => {
  it("accepts an http(s) URL and refuses anything else without repeating it", () => {
    expect(parseRpcEndpoint("https://base-sepolia.example/v2/secret-key\n", "RECONCILER_RPC_URL_FILE")).toBe("https://base-sepolia.example/v2/secret-key");
    for (const raw of ["file:///etc/passwd", "not a url secret-key", ""]) {
      const error = (() => { try { parseRpcEndpoint(raw, "RECONCILER_RPC_URL_FILE"); return undefined; } catch (caught) { return caught as Error; } })();
      expect(error?.message).toBe("the RECONCILER_RPC_URL_FILE configuration is invalid");
    }
  });
});

describe("chain evidence identifiers and the RPC reader", () => {
  it("uses the EIP-3009 and ERC-20 identifiers viem derives", () => {
    expect(AUTHORIZATION_USED_TOPIC).toBe(toEventSelector("AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)"));
    expect(TRANSFER_TOPIC).toBe(toEventSelector("Transfer(address indexed from, address indexed to, uint256 value)"));
    expect(AUTHORIZATION_STATE_SELECTOR).toBe(toFunctionSelector("authorizationState(address authorizer, bytes32 nonce)"));
  });

  it("retries a failed read with capped backoff, then fails without naming the endpoint", async () => {
    const delays: number[] = [];
    let calls = 0;
    const secretUrl = "https://rpc.invalid/private-key-in-path";
    const failing = createRpcChainReader({
      url: secretUrl, attempts: 4, backoffMs: 10, maxBackoffMs: 25,
      sleep: async ms => { delays.push(ms); },
      fetch: async () => { calls += 1; return new Response("unavailable", { status: 503 }); },
    });
    const error = await failing.latestBlock().catch((caught: unknown) => caught as Error);
    expect(calls).toBe(4);
    expect(delays).toEqual([10, 20, 25]);
    expect(String(error)).not.toContain("rpc.invalid");
    expect(String(error)).not.toContain("private");

    let answered = 0;
    const flaky = createRpcChainReader({
      url: secretUrl, attempts: 3, backoffMs: 1, sleep: async () => undefined,
      fetch: async () => (answered++ === 0 ? new Response("{}", { status: 502 }) : Response.json({ jsonrpc: "2.0", id: 1, result: "0x10" })),
    });
    expect(await flaky.latestBlock()).toBe(16n);
    const malformed = createRpcChainReader({ url: secretUrl, attempts: 1, fetch: async () => Response.json({ jsonrpc: "2.0", id: 1, result: "ten" }) });
    await expect(malformed.latestBlock()).rejects.toThrow();
  });
});

describe("receipt identity", () => {
  const quote = createQuote("http://127.0.0.1:3402/api/orders/x/purchase", "base-sepolia");
  const payer = `0x${"1f".repeat(20)}`;
  const nonce = `0x${"ab".repeat(32)}`;
  const binding = { mode: "base-sepolia" as const, network: quote.network, asset: quote.asset, payer, nonce, digest: "0".repeat(64), validAfter: "0", validBefore: "4000000000" };
  const [txA, txB] = [`0x${"a".repeat(64)}`, `0x${"b".repeat(64)}`];
  const blockHash = (block: number): string => `0x${block.toString(16).padStart(64, "c")}`;
  const pad32 = (address: string): string => `0x${address.slice(2).padStart(64, "0")}`;

  /** A receipt for transaction A whose matching logs carry the given transaction and block identity. */
  function evidenceFor(logIdentity: { tx: string; block: number; hash: string }) {
    const log = (topics: string[], data: string) => ({ address: quote.asset, topics, data, blockNumber: `0x${logIdentity.block.toString(16)}`,
      blockHash: logIdentity.hash, transactionHash: logIdentity.tx, logIndex: "0x0", removed: false });
    const receipt = { transactionHash: txA, status: "0x1", blockNumber: "0x5", blockHash: blockHash(5), logs: [
      log([AUTHORIZATION_USED_TOPIC, pad32(payer), nonce], "0x"),
      log([TRANSFER_TOPIC, pad32(payer), pad32(quote.payTo)], `0x${BigInt(quote.amountAtomic).toString(16).padStart(64, "0")}`),
    ] };
    const results: Record<string, unknown> = { eth_chainId: "0x14a34", eth_blockNumber: "0x9", eth_getTransactionReceipt: receipt,
      eth_getBlockByNumber: { hash: blockHash(5), timestamp: "0x1" } };
    const reader = createRpcChainReader({ url: "http://127.0.0.1:9/rpc", attempts: 1, fetch: async (_url, init) => {
      const request = JSON.parse(String(init?.body)) as { id: number; method: string };
      return Response.json({ jsonrpc: "2.0", id: request.id, result: results[request.method] ?? null });
    } });
    return collectChainEvidence(reader, { binding, quote, scanFromBlock: 0n, txHash: txA });
  }

  it("confirms a receipt whose logs belong to its own transaction and block", async () => {
    expect(await evidenceFor({ tx: txA, block: 5, hash: blockHash(5) })).toMatchObject({ state: "confirmed", transfer: { txHash: txA, blockHash: blockHash(5) } });
  });

  it("keeps a receipt unresolved when its logs name another transaction or block", async () => {
    expect(await evidenceFor({ tx: txB, block: 5, hash: blockHash(5) })).toMatchObject({ state: "unresolved", code: "receipt_inconsistent" });
    expect(await evidenceFor({ tx: txA, block: 6, hash: blockHash(5) })).toMatchObject({ state: "unresolved", code: "receipt_inconsistent" });
    expect(await evidenceFor({ tx: txA, block: 5, hash: blockHash(6) })).toMatchObject({ state: "unresolved", code: "receipt_inconsistent" });
  });

  /** A receipt for transaction A carrying exactly the given logs, in order. */
  function receiptWith(logs: Array<{ topics: string[]; data: string }>) {
    const receipt = { transactionHash: txA, status: "0x1", blockNumber: "0x5", blockHash: blockHash(5),
      logs: logs.map((entry, index) => ({ address: quote.asset, ...entry, blockNumber: "0x5", blockHash: blockHash(5),
        transactionHash: txA, logIndex: `0x${index.toString(16)}`, removed: false })) };
    const results: Record<string, unknown> = { eth_chainId: "0x14a34", eth_blockNumber: "0x9", eth_getTransactionReceipt: receipt,
      eth_getBlockByNumber: { hash: blockHash(5), timestamp: "0x1" } };
    const reader = createRpcChainReader({ url: "http://127.0.0.1:9/rpc", attempts: 1, fetch: async (_url, init) => {
      const request = JSON.parse(String(init?.body)) as { id: number; method: string };
      return Response.json({ jsonrpc: "2.0", id: request.id, result: results[request.method] ?? null });
    } });
    return collectChainEvidence(reader, { binding, quote, scanFromBlock: 0n, txHash: txA });
  }

  const authorizationLog = (consumedNonce: string) => ({ topics: [AUTHORIZATION_USED_TOPIC, pad32(payer), consumedNonce], data: "0x" });
  const transferLog = (to: string, atomic = quote.amountAtomic) => ({
    topics: [TRANSFER_TOPIC, pad32(payer), pad32(to)],
    data: `0x${BigInt(atomic).toString(16).padStart(64, "0")}`,
  });

  it("does not confirm a receipt whose quoted transfer belongs to another authorization", async () => {
    // The adversary's reproduction: nonce A consumes its authorization, a transfer for the quoted
    // amount is emitted by a different authorization (nonce B), and the receipt must stay unresolved
    // rather than credit this order.
    const otherNonce = `0x${"cd".repeat(32)}`;
    const stranger = `0x${"7e".repeat(20)}`;
    const evidence = await receiptWith([
      authorizationLog(nonce),
      transferLog(stranger),
      authorizationLog(otherNonce),
      transferLog(quote.payTo),
    ]);
    expect(evidence).toMatchObject({ state: "unresolved" });
  });

  it("does not confirm when the quoted transfer is not the one this authorization used", async () => {
    const evidence = await receiptWith([authorizationLog(nonce), transferLog(quote.payTo)]);
    expect(evidence).toMatchObject({ state: "confirmed" });
    const duplicated = await receiptWith([authorizationLog(nonce), transferLog(quote.payTo), transferLog(quote.payTo)]);
    expect(duplicated).toMatchObject({ state: "unresolved", code: "ambiguous_authorization_use" });
  });
});
