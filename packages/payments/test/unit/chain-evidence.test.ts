import { describe, expect, it } from "vitest";
import { toEventSelector, toFunctionSelector } from "viem";
import { AUTHORIZATION_STATE_SELECTOR, AUTHORIZATION_USED_TOPIC, createRpcChainReader, TRANSFER_TOPIC } from "../../src/index.ts";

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
