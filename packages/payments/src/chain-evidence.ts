import type { PaymentQuote } from "@fulfill402/contracts";
import type { AuthorizationBinding } from "./types.ts";

/** keccak256("Transfer(address,address,uint256)") and keccak256("AuthorizationUsed(address,bytes32)"); checked against viem in tests. */
export const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
export const AUTHORIZATION_USED_TOPIC = "0x98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5";
/** Base Sepolia's EIP-155 chain id (CAIP-2 eip155:84532); evidence from any other chain is not evidence. */
export const BASE_SEPOLIA_CHAIN_ID = 84532n;

export interface ChainLog {
  address: string;
  topics: readonly string[];
  /** ABI data as 0x-hex. */
  data: string;
  blockNumber: bigint;
  blockHash: string;
  transactionHash: string;
  removed?: boolean;
}

export interface ChainReceipt {
  transactionHash: string;
  status: "success" | "reverted";
  blockNumber: bigint;
  blockHash: string;
  logs: readonly ChainLog[];
}

/** The read-only chain surface the reconciler needs. Each call is one bounded RPC read with its own timeout and retries. */
export interface ChainReader {
  chainId(): Promise<bigint>;
  latestBlock(): Promise<bigint>;
  receipt(txHash: string): Promise<ChainReceipt | null>;
  /** The hash of the block currently canonical at this height, or null when it is not known. */
  canonicalBlockHash(blockNumber: bigint): Promise<string | null>;
  /** Block timestamp in seconds. */
  blockTimestamp(blockNumber: bigint): Promise<bigint>;
  /** Logs of one contract and topic filter within an inclusive range the caller bounds. */
  logs(query: { address: string; topic0: string; topic1: string; topic2: string; fromBlock: bigint; toBlock: bigint }): Promise<readonly ChainLog[]>;
  /** EIP-3009 authorizationState(authorizer, nonce) at the latest block. */
  nonceUsed(asset: string, payer: string, nonce: string): Promise<boolean>;
}

export interface EvidenceLimits {
  /** Widest log range of one read, in blocks. */
  maxRange: bigint;
  /** Most log reads of one pass; an unfinished scan reports where to resume. */
  maxReads: number;
}

export const DEFAULT_EVIDENCE_LIMITS: EvidenceLimits = { maxRange: 2000n, maxReads: 5 };

export interface EvidenceRequest {
  binding: AuthorizationBinding;
  quote: PaymentQuote;
  /** Block recorded before dispatch; the lost-hash scan never starts earlier. */
  scanFromBlock: bigint;
  /** The persisted first unread block of earlier passes, if any. */
  resumeFrom?: bigint;
  /** The persisted candidate transaction an earlier pass found, if any. */
  candidateTxHash?: string;
  /** A broadcast hash, when one was recorded: the known-hash path. */
  txHash?: string;
  limits?: EvidenceLimits;
}

/** Durable scan progress: the caller persists it so the next pass continues with the evidence already found. */
export interface ScanProgress {
  resumeFrom?: bigint;
  candidateTxHash?: string;
}

export interface ConfirmedTransfer {
  txHash: string;
  blockHash: string;
  blockNumber: bigint;
  confirmations: number;
}

/**
 * `confirmed` is the only outcome that may admit an order. `unresolved` codes are diagnostics; none
 * of them, including `authorization_expired_unused`, changes the payment (ADR-048).
 */
export type ChainEvidence =
  | ({ state: "confirmed"; transfer: ConfirmedTransfer } & ScanProgress)
  | ({ state: "unresolved"; code: string } & ScanProgress);

const pad32 = (address: string): string => `0x${address.slice(2).toLowerCase().padStart(64, "0")}`;
const lower = (value: string): string => value.toLowerCase();
const minBig = (a: bigint, b: bigint): bigint => (a < b ? a : b);
const maxBig = (a: bigint, b: bigint): bigint => (a > b ? a : b);

function usesAuthorization(log: ChainLog, asset: string, binding: AuthorizationBinding): boolean {
  return !log.removed && lower(log.address) === asset && log.topics[0] === AUTHORIZATION_USED_TOPIC
    && lower(log.topics[1] ?? "") === pad32(binding.payer) && lower(log.topics[2] ?? "") === lower(binding.nonce);
}

/**
 * Checks one receipt against the order: a successful transaction whose logs, from the expected
 * asset, show this authorizer consuming this nonce and exactly one transfer of the quoted amount
 * from the payer to the payee, in a block that is still canonical and confirmed deeply enough.
 */
async function verifyReceipt(reader: ChainReader, request: EvidenceRequest, txHash: string, progress: ScanProgress): Promise<ChainEvidence> {
  const { binding, quote } = request;
  const open = (code: string): ChainEvidence => ({ state: "unresolved", code, ...progress });
  const receipt = await reader.receipt(txHash);
  if (!receipt) return open("receipt_not_found");
  if (lower(receipt.transactionHash) !== lower(txHash)) return open("evidence_mismatch");
  if (receipt.status !== "success") return open("receipt_reverted");
  // Every log of a receipt belongs to that transaction and block; an answer that says otherwise is not evidence.
  if (receipt.logs.some(log => lower(log.transactionHash) !== lower(receipt.transactionHash) || log.blockNumber !== receipt.blockNumber
    || lower(log.blockHash) !== lower(receipt.blockHash))) return open("receipt_inconsistent");
  const asset = lower(quote.asset);
  const own = receipt.logs.filter(log => lower(log.address) === asset && !log.removed && lower(log.blockHash) === lower(receipt.blockHash));
  const amount = `0x${BigInt(quote.amountAtomic).toString(16).padStart(64, "0")}`;

  // A receipt may consume several authorizations, and an unrelated transfer can match the quoted
  // payer, payee and amount. Counting the two independently would then "confirm" a payment whose own
  // authorization went somewhere else, which would credit the wrong order. So the evidence must be an
  // association, not two coincidences: exactly one AuthorizationUsed for this payer and nonce, and the
  // transfer it authorizes immediately after it in the same receipt (EIP-3009 emits them in that order).
  const authorized = own.findIndex(log => usesAuthorization(log, asset, binding));
  if (authorized === -1) return open("evidence_mismatch");
  if (own.filter(log => usesAuthorization(log, asset, binding)).length !== 1) return open("ambiguous_authorization_use");
  const isQuotedTransfer = (log: ChainLog): boolean => log.topics[0] === TRANSFER_TOPIC
    && lower(log.topics[1] ?? "") === pad32(binding.payer) && lower(log.topics[2] ?? "") === pad32(quote.payTo)
    && lower(log.data) === amount;
  const matchingTransfers = own.filter(isQuotedTransfer);
  // No quoted transfer at all is a plain mismatch; more than one is genuine ambiguity.
  if (matchingTransfers.length === 0) return open("evidence_mismatch");
  if (matchingTransfers.length > 1) return open("ambiguous_authorization_use");
  const after = own[authorized + 1];
  if (!after || after !== matchingTransfers[0]) return open("evidence_mismatch");
  const canonical = await reader.canonicalBlockHash(receipt.blockNumber);
  if (canonical === null || lower(canonical) !== lower(receipt.blockHash)) return open("block_not_canonical");
  const head = await reader.latestBlock();
  const confirmations = head >= receipt.blockNumber ? Number(head - receipt.blockNumber) + 1 : 0;
  if (confirmations < quote.confirmationDepth) return open("insufficient_confirmations");
  return {
    state: "confirmed",
    ...progress,
    transfer: { txHash: lower(txHash), blockHash: lower(receipt.blockHash), blockNumber: receipt.blockNumber, confirmations },
  };
}

/**
 * Settlement evidence for one open real payment (docs/04).
 *
 * Known hash: its receipt is checked. Lost hash: bounded ranges of the asset's AuthorizationUsed
 * logs for this payer and nonce are read from the persisted cursor, never before the recorded start
 * block, at most `maxReads` ranges of `maxRange` blocks per pass. A matching log in a confirmed block
 * becomes the candidate; it is returned with the progress and passed back on the next pass, so
 * evidence found before a scan ran out of reads is never forgotten (D2). A match above the confirmed
 * frontier is used within the pass but not persisted: the cursor stops at the frontier and the next
 * pass reads those blocks again, because a reorganization there can still change their logs. Once
 * the scan reaches the head, the candidate goes through the receipt check. Two different transactions
 * claiming the authorization are ambiguous and stay unresolved.
 *
 * An incomplete scan, an unreadable node, a nonce flagged used with no matching transfer, or any
 * mismatch is `unresolved`, never negative evidence (T18).
 */
export async function collectChainEvidence(reader: ChainReader, request: EvidenceRequest): Promise<ChainEvidence> {
  const limits = request.limits ?? DEFAULT_EVIDENCE_LIMITS;
  const { binding, quote } = request;
  const asset = lower(quote.asset);
  const start = maxBig(request.resumeFrom ?? request.scanFromBlock, request.scanFromBlock);
  let candidate = request.candidateTxHash === undefined ? undefined : lower(request.candidateTxHash);
  let unconfirmed: string | undefined;
  let cursor = start;
  const progress = (): ScanProgress => ({ resumeFrom: cursor, ...(candidate === undefined ? {} : { candidateTxHash: candidate }) });
  try {
    if ((await reader.chainId()) !== BASE_SEPOLIA_CHAIN_ID) return { state: "unresolved", code: "wrong_chain", ...progress() };
    if (request.txHash) return await verifyReceipt(reader, request, request.txHash, progress());
    const head = await reader.latestBlock();
    // The newest block with the configured number of included blocks (itself included).
    const confirmedTip = head - BigInt(quote.confirmationDepth) + 1n;
    let from = start;
    for (let reads = 0; from <= head; reads += 1) {
      if (reads >= limits.maxReads) return { state: "unresolved", code: "scan_incomplete", ...progress() };
      const to = minBig(from + limits.maxRange - 1n, head);
      const logs = await reader.logs({
        address: asset, topic0: AUTHORIZATION_USED_TOPIC, topic1: pad32(binding.payer), topic2: lower(binding.nonce), fromBlock: from, toBlock: to,
      });
      for (const log of logs) {
        if (!usesAuthorization(log, asset, binding) || log.blockNumber < from || log.blockNumber > to) continue;
        const found = lower(log.transactionHash);
        const known = candidate ?? unconfirmed;
        // A second transaction claiming this authorization: the cursor stays before this range, so every later pass sees the conflict.
        if (known !== undefined && known !== found) return { state: "unresolved", code: "ambiguous_authorization_use", ...progress() };
        if (log.blockNumber <= confirmedTip) candidate = found;
        else unconfirmed = found;
      }
      from = to + 1n;
      cursor = maxBig(start, minBig(from, confirmedTip + 1n));
    }
    const found = candidate ?? unconfirmed;
    if (found !== undefined) return await verifyReceipt(reader, request, found, progress());
    // Nothing found in a complete scan. That is not evidence of non-payment: the nonce state and clock are only diagnostics here.
    if (await reader.nonceUsed(asset, binding.payer, binding.nonce)) {
      return { state: "unresolved", code: "nonce_used_without_matching_transfer", ...progress() };
    }
    if (confirmedTip >= 0n && (await reader.blockTimestamp(confirmedTip)) > BigInt(binding.validBefore)) {
      return { state: "unresolved", code: "authorization_expired_unused", ...progress() };
    }
    return { state: "unresolved", code: "settlement_not_observed", ...progress() };
  } catch {
    // An unavailable or misbehaving node says nothing about the payment; progress already made is kept.
    return { state: "unresolved", code: "evidence_unavailable", ...progress() };
  }
}
