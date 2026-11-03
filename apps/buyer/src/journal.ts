import { randomUUID } from "node:crypto";
import { constants, closeSync, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { idempotencyKeySchema, orderInputSchema, orderStatusSchema, SafeError, type OrderInput, type OrderStatus } from "@fulfill402/contracts";
import type { BuyerLease } from "./state.ts";

const VERSION = "fulfill402.buyer.v1";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PHASES = ["intent", "order", "authorization", "dispatch", "status"] as const;
type Phase = (typeof PHASES)[number];
const MAX_FILE_BYTES = 64 * 1024;

export interface JournalIntent {
  version: typeof VERSION;
  input: OrderInput;
  inputHash: string;
  idempotencyKey: string;
}

interface OrderRecord { version: typeof VERSION; order: OrderStatus }
interface AuthorizationRecord { version: typeof VERSION; orderId: string; header: string }
interface DispatchRecord { version: typeof VERSION; orderId: string }

/** Sensitive material stays in authorization only; callers must never log this object. */
export interface BuyerJournal {
  intent: JournalIntent;
  order?: OrderStatus;
  authorization?: string;
  dispatched: boolean;
  status?: OrderStatus;
}

function invalid(): never {
  throw new SafeError("invalid_config", "the retained buyer journal is malformed, incomplete or unsafe; inspect it without creating another authorization");
}

function code(error: unknown): string { return (error as NodeJS.ErrnoException | undefined)?.code ?? ""; }
function plain(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
function runId(value: string): void { if (!UUID.test(value)) invalid(); }
function journalDir(stateDir: string): string { return join(stateDir, "journal"); }
function phasePath(stateDir: string, id: string, phase: Phase): string {
  runId(id);
  return join(journalDir(stateDir), `${id}.${phase}.json`);
}

function privateDirectory(path: string): void {
  const info = lstatSync(path);
  if (!info.isDirectory() || info.isSymbolicLink() || (process.platform !== "win32" && (info.mode & 0o077) !== 0)) invalid();
}

/** Only the configured state directory is created; symlinks are never followed. */
export function initializeBuyerJournal(stateDir: string): void {
  try {
    try { privateDirectory(stateDir); } catch (error) {
      if (code(error) !== "ENOENT") throw error;
      mkdirSync(stateDir, { recursive: true, mode: 0o700 });
      privateDirectory(stateDir);
    }
    const dir = journalDir(stateDir);
    try { privateDirectory(dir); } catch (error) {
      if (code(error) !== "ENOENT") throw error;
      mkdirSync(dir, { mode: 0o700 });
      privateDirectory(dir);
    }
  } catch { invalid(); }
}

function read(stateDir: string, id: string, phase: Phase): unknown | undefined {
  let fd: number | undefined;
  try {
    privateDirectory(stateDir);
    privateDirectory(journalDir(stateDir));
    const path = phasePath(stateDir, id, phase);
    const before = lstatSync(path);
    if (!before.isFile() || before.isSymbolicLink()) invalid();
    const noFollow = process.platform === "win32" ? 0 : constants.O_NOFOLLOW;
    fd = openSync(path, constants.O_RDONLY | noFollow);
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > MAX_FILE_BYTES || (process.platform !== "win32" && (info.mode & 0o077) !== 0)) invalid();
    return JSON.parse(readFileSync(fd, "utf8")) as unknown;
  } catch (error) {
    if (code(error) === "ENOENT") return undefined;
    invalid();
  } finally { if (fd !== undefined) closeSync(fd); }
}

function intent(value: unknown, id: string): JournalIntent {
  if (!plain(value, ["version", "input", "inputHash", "idempotencyKey"]) || value["version"] !== VERSION
    || !orderInputSchema.safeParse(value["input"]).success || !idempotencyKeySchema.safeParse(value["idempotencyKey"]).success
    || typeof value["inputHash"] !== "string" || !/^[0-9a-f]{64}$/.test(value["inputHash"])) invalid();
  const parsed = value as unknown as JournalIntent;
  if (parsed.input.runId !== id) invalid();
  return parsed;
}

function order(value: unknown, retained: JournalIntent): OrderStatus {
  if (!plain(value, ["version", "order"]) || value["version"] !== VERSION) invalid();
  const parsed = orderStatusSchema.safeParse(value["order"]);
  if (!parsed.success || parsed.data.runId !== retained.input.runId || parsed.data.inputHash !== retained.inputHash) invalid();
  return parsed.data;
}

function authorization(value: unknown, orderId: string): string {
  if (!plain(value, ["version", "orderId", "header"]) || value["version"] !== VERSION || value["orderId"] !== orderId
    || typeof value["header"] !== "string" || value["header"].length < 16 || value["header"].length > 32 * 1024
    || !/^[A-Za-z0-9+/]+={0,2}$/.test(value["header"])) invalid();
  return value["header"];
}

function sameOrder(value: OrderStatus, retained: OrderStatus): void {
  if (value.orderId !== retained.orderId || value.runId !== retained.runId || value.inputHash !== retained.inputHash
    || value.mode !== retained.mode || value.purchaseUrl !== retained.purchaseUrl || value.statusUrl !== retained.statusUrl
    || value.resultUrl !== retained.resultUrl || JSON.stringify(value.quote) !== JSON.stringify(retained.quote)) invalid();
}

/** Reads every known phase and refuses orphaned phases rather than starting over. */
export function readBuyerJournal(stateDir: string, id: string): BuyerJournal | undefined {
  runId(id);
  initializeBuyerJournal(stateDir);
  let files: string[];
  try { files = readdirSync(journalDir(stateDir)); } catch { invalid(); }
  const allowed = new Set(PHASES.map(phase => `${id}.${phase}.json`));
  if (files.some(name => name.startsWith(`${id}.`) && name.endsWith(".json") && !allowed.has(name))) invalid();
  const initial = read(stateDir, id, "intent");
  if (initial === undefined) {
    if (PHASES.slice(1).some(phase => read(stateDir, id, phase) !== undefined)) invalid();
    return undefined;
  }
  const retained = intent(initial, id);
  const result: BuyerJournal = { intent: retained, dispatched: false };
  const created = read(stateDir, id, "order");
  const auth = read(stateDir, id, "authorization");
  const dispatched = read(stateDir, id, "dispatch");
  const snapshot = read(stateDir, id, "status");
  if (created === undefined) {
    if (auth !== undefined || dispatched !== undefined || snapshot !== undefined) invalid();
    return result;
  }
  result.order = order(created, retained);
  if (auth !== undefined) result.authorization = authorization(auth, result.order.orderId);
  if (dispatched !== undefined) {
    if (auth === undefined || !plain(dispatched, ["version", "orderId"]) || dispatched["version"] !== VERSION
      || dispatched["orderId"] !== result.order.orderId) invalid();
    result.dispatched = true;
  }
  if (snapshot !== undefined) {
    result.status = order(snapshot, retained);
    sameOrder(result.status, result.order);
  }
  return result;
}

function syncDirectory(dir: string): void {
  if (process.platform === "win32") return;
  const fd = openSync(dir, constants.O_RDONLY);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

/**
 * Immutable phases use exclusive hard-link publication of a complete fsynced file. A delayed old
 * holder cannot replace a successor's authorization even if it resumes after its last lease check.
 * Only the safe status snapshot is replaced by rename. Server idempotency still fences dispatch.
 */
function publish(stateDir: string, id: string, phase: Phase, value: unknown, lease: BuyerLease, replace = false): unknown {
  runId(id);
  initializeBuyerJournal(stateDir);
  lease.assertHeld();
  const prior = read(stateDir, id, phase);
  if (prior !== undefined && !replace) return prior;
  const dir = journalDir(stateDir);
  const temporary = join(dir, `.${id}.${phase}.${randomUUID()}.tmp`);
  let fd: number | undefined;
  try {
    fd = openSync(temporary, "wx", 0o600);
    writeFileSync(fd, JSON.stringify(value), "utf8");
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    lease.assertHeld();
    if (replace) renameSync(temporary, phasePath(stateDir, id, phase));
    else {
      try { linkSync(temporary, phasePath(stateDir, id, phase)); } catch (error) {
        if (code(error) !== "EEXIST") throw error;
        return read(stateDir, id, phase);
      }
    }
    syncDirectory(dir);
    return value;
  } catch (error) {
    // Ownership errors already have safe messages and must remain distinguishable by the CLI.
    if (error instanceof Error && error.name === "LeaseLostError") throw error;
    invalid();
  } finally {
    if (fd !== undefined) closeSync(fd);
    try { unlinkSync(temporary); } catch { /* A published rename leaves no temporary path. */ }
  }
}

export function publishIntent(stateDir: string, value: Omit<JournalIntent, "version">, lease: BuyerLease): JournalIntent {
  const initial: JournalIntent = { version: VERSION, ...value };
  const result = intent(publish(stateDir, value.input.runId, "intent", initial, lease), value.input.runId);
  if (result.idempotencyKey !== value.idempotencyKey || result.inputHash !== value.inputHash
    || JSON.stringify(result.input) !== JSON.stringify(value.input)) invalid();
  return result;
}

export function publishOrder(stateDir: string, retained: JournalIntent, value: OrderStatus, lease: BuyerLease): OrderStatus {
  const record: OrderRecord = { version: VERSION, order: value };
  const result = order(publish(stateDir, retained.input.runId, "order", record, lease), retained);
  sameOrder(result, value);
  return result;
}

export function publishAuthorization(stateDir: string, retained: BuyerJournal & { order: OrderStatus }, header: string, lease: BuyerLease): string {
  const record: AuthorizationRecord = { version: VERSION, orderId: retained.order.orderId, header };
  return authorization(publish(stateDir, retained.intent.input.runId, "authorization", record, lease), retained.order.orderId);
}

export function publishDispatch(stateDir: string, retained: BuyerJournal & { order: OrderStatus }, lease: BuyerLease): void {
  const record: DispatchRecord = { version: VERSION, orderId: retained.order.orderId };
  const result = publish(stateDir, retained.intent.input.runId, "dispatch", record, lease);
  if (!plain(result, ["version", "orderId"]) || result["version"] !== VERSION || result["orderId"] !== retained.order.orderId) invalid();
}

export function publishStatus(stateDir: string, retained: BuyerJournal & { order: OrderStatus }, value: OrderStatus, lease: BuyerLease): void {
  sameOrder(value, retained.order);
  publish(stateDir, retained.intent.input.runId, "status", { version: VERSION, order: value }, lease, true);
}
