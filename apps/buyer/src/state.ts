import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  utimesSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

/**
 * The buyer's private state directory (a named volume in Compose) holds the journal directory,
 * which later milestones fill, and the buyer lock, which the daemon, or the CLI while it acts,
 * holds so that two buyers never act at once. Nothing here reads, rewrites or deletes journal files.
 *
 * The lock is a directory, `buyer.lock/`, holding exactly one entry: `owner-<token>`, whose mtime is
 * its holder's last renewal, or `barrier-<token>`, left by a takeover. Every change is conditional
 * on the thing it changes, so a decision made on an outdated view fails instead of doing harm:
 * - Publication builds the directory privately, owner file included, and renames it into place. A
 *   rename never replaces a directory with an entry in it, and nobody sees a half-written lock.
 * - Renewal touches only the holder's own owner file, a path no other holder ever has.
 * - Takeover renames the one entry it judged stale to its own barrier name, inside the lock, so the
 *   lock is never empty while a previous holder might still act. A renamed file can no longer be
 *   renewed, so its mtime is judged again: if it is still stale the barrier is deleted and the lock
 *   published; if a renewal landed after all, the barrier keeps that mtime and becomes stale (and
 *   reclaimable) only STALE_MS later.
 * - Release deletes only the holder's own owner file, then the directory only if it is empty.
 *
 * Time: a holder fences itself FENCE_MS after its last renewal, by the wall or the monotonic clock,
 * and stops acting; others treat a lock as stale only STALE_MS after that renewal. So the lock is
 * published only where no holder can still pass assertHeld, and ambiguity always means "busy".
 *
 * Assumptions: all buyers share one host clock and a local filesystem with atomic rename (a Docker
 * volume or local disk). A backward clock jump only delays takeover; a forward jump can shorten
 * the margin below. assertHeld covers what starts right after it: an action must finish well
 * within STALE_MS - FENCE_MS of it, or carry its own fencing (purchases do, from M2).
 */
export const JOURNAL_DIR = "journal";
export const LOCK_DIR = "buyer.lock";
export const RENEW_MS = 2000;
export const FENCE_MS = 8000;
export const STALE_MS = 15_000;

const OWNER_PREFIX = "owner-";
const BARRIER_PREFIX = "barrier-";
const STAGING_PREFIX = ".buyer.lock.new-";
const TOKEN = /^[A-Za-z0-9_-]{1,64}$/;
/**
 * Errors from a rename or removal that lost a race; they never mean the lock is ours. On Windows a
 * rename onto an existing directory, or of a file another process is using, is refused with these.
 */
const CONTENDED = new Set(["ENOENT", "ENOTEMPTY", "EEXIST", "ENOTDIR", ...(process.platform === "win32" ? ["EPERM", "EACCES", "EBUSY"] : [])]);

export type BuyerRole = "daemon" | "cli";

export interface LockOwner {
  token: string;
  role: BuyerRole;
  pid: number;
  startedAt: string;
}

export interface Clock {
  wall(): number;
  monotonic(): number;
}

export const SYSTEM_CLOCK: Clock = { wall: () => Date.now(), monotonic: () => performance.now() };

/** Pauses for deterministic interleaving tests; production code passes none. */
export interface LockHooks {
  /** After the lock was judged absent or stale, before anything changes. */
  afterInspect?(state: "absent" | "stale"): void;
  /** After the stale entry was renamed to this acquirer's barrier, before it is judged again. */
  afterReclaimMove?(): void;
  /** After the barrier was judged stale again, before it is deleted. */
  afterReclaimCheck?(): void;
  /** After the private owner file was created exclusively, before anything is written to it. */
  afterCreate?(): void;
  /** After the private lock directory is complete, before it is renamed into place. */
  beforePublish?(): void;
  /** After the lock is in place, before the new lease is checked once. */
  afterPublish?(): void;
  /** In renew, after the checks, before the owner file is touched. */
  beforeTouch?(): void;
  /** In assertHeld and renew, after the lock's contents were checked, before the clock is read again. */
  afterOwnershipCheck?(): void;
  /** In release, after the owner file is deleted, before the empty directory is removed. */
  afterRelease?(): void;
}

/** held: a live holder; settling: changing hands or recovering, retry later; unrecognized: needs an operator. */
export type BusyReason = "held" | "settling" | "unrecognized";

export class BuyerBusyError extends Error {
  readonly reason: BusyReason;

  constructor(reason: BusyReason) {
    super(
      reason === "unrecognized"
        ? "the buyer lock directory has unexpected contents and is never taken over automatically"
        : "another buyer process holds the buyer lock, or the lock is changing hands",
    );
    this.name = "BuyerBusyError";
    this.reason = reason;
  }
}

export class LeaseLostError extends Error {
  /** The filesystem error code behind the loss, when there was one. */
  readonly code: string | undefined;

  constructor(code?: string) {
    super("this process no longer holds the buyer lock");
    this.name = "LeaseLostError";
    this.code = code;
  }
}

/** Creates the directories if they are missing; existing files are left exactly as they are. */
export function ensureStateDir(dir: string): void {
  mkdirSync(join(dir, JOURNAL_DIR), { recursive: true, mode: 0o700 });
}

export function journalEntryCount(dir: string): number {
  try {
    return readdirSync(join(dir, JOURNAL_DIR)).filter(name => name.endsWith(".json")).length;
  } catch {
    return 0;
  }
}

export interface LockInspection {
  /** absent; held (a live owner); stale (reclaimable); unknown (not provably stale: treat as held). */
  state: "absent" | "held" | "stale" | "unknown";
  /** For unknown: a barrier or an empty directory that is not stale yet, or contents this code never creates. */
  detail?: "settling" | "unrecognized";
  /** The lock's single entry, for held and stale locks that have one. */
  entry?: string;
  /** Milliseconds since that entry's mtime: for an owner file, since its last renewal. */
  age?: number;
  /** The owner's record, when the entry is an owner file that parses. */
  owner?: LockOwner;
}

interface Stamp {
  wall: number;
  monotonic: number;
}

function code(error: unknown): string {
  return (error as NodeJS.ErrnoException | undefined)?.code ?? "";
}

function stamp(clock: Clock): Stamp {
  return { wall: clock.wall(), monotonic: clock.monotonic() };
}

function readOwner(file: string): LockOwner | undefined {
  try {
    const value = JSON.parse(readFileSync(file, "utf8")) as Partial<LockOwner>;
    return typeof value.token === "string" && (value.role === "daemon" || value.role === "cli") ? (value as LockOwner) : undefined;
  } catch {
    return undefined;
  }
}

/** Judges the lock without changing it. Anything not provably stale counts as held. */
export function inspectLock(stateDir: string, clock: Clock = SYSTEM_CLOCK): LockInspection {
  const lock = join(stateDir, LOCK_DIR);
  const unrecognized: LockInspection = { state: "unknown", detail: "unrecognized" };
  try {
    // Only a real directory holding one regular file is a lock this code made. Anything else (a
    // symlink, a file, a subdirectory, a second entry) is never taken over and needs an operator.
    if (!lstatSync(lock).isDirectory()) return unrecognized;
    const entries = readdirSync(lock);
    if (entries.length === 0) {
      // Left by a release in progress, a crash during one, or a takeover about to publish.
      return clock.wall() - lstatSync(lock).mtimeMs > STALE_MS ? { state: "stale" } : { state: "unknown", detail: "settling" };
    }
    const entry = entries[0]!;
    if (entries.length > 1 || !(entry.startsWith(OWNER_PREFIX) || entry.startsWith(BARRIER_PREFIX))) return unrecognized;
    const path = join(lock, entry);
    const info = lstatSync(path);
    if (!info.isFile()) return unrecognized;
    // A future mtime (negative age) proves nothing, so it never counts as stale.
    const age = clock.wall() - info.mtimeMs;
    if (entry.startsWith(BARRIER_PREFIX)) return age > STALE_MS ? { state: "stale", entry, age } : { state: "unknown", detail: "settling" };
    const owner = readOwner(path);
    return { state: age > STALE_MS ? "stale" : "held", entry, age, ...(owner ? { owner } : {}) };
  } catch (error) {
    if (code(error) === "ENOENT") {
      // No lock, or one that changed while being read because someone else is acting on it.
      return existsSync(lock) ? { state: "unknown", detail: "settling" } : { state: "absent" };
    }
    if (code(error) === "ENOTDIR") return unrecognized;
    throw error;
  }
}

/**
 * Takes a stale entry out of the lock, leaving the lock an empty directory for publication to
 * replace. Throws BuyerBusyError whenever the lock turns out not to be ours to take.
 */
function takeOverStale(stateDir: string, entry: string, token: string, clock: Clock, hooks: LockHooks): void {
  const lock = join(stateDir, LOCK_DIR);
  const barrier = join(lock, `${BARRIER_PREFIX}${token}`);
  try {
    // Only the entry judged stale moves: if it is gone, it was released or taken over meanwhile.
    renameSync(join(lock, entry), barrier);
  } catch (error) {
    if (CONTENDED.has(code(error))) throw new BuyerBusyError("settling");
    throw error;
  }
  hooks.afterReclaimMove?.();
  let finalAge: number;
  try {
    finalAge = clock.wall() - lstatSync(barrier).mtimeMs;
  } catch (error) {
    // Another acquirer took this barrier over in turn.
    if (CONTENDED.has(code(error))) throw new BuyerBusyError("settling");
    throw error;
  }
  if (!(finalAge > STALE_MS)) {
    // A renewal landed between the inspection and the rename. That holder has lost the lock but may
    // act until its fence, so the barrier stays and becomes stale STALE_MS after that renewal.
    throw new BuyerBusyError("settling");
  }
  hooks.afterReclaimCheck?.();
  try {
    unlinkSync(barrier);
  } catch (error) {
    if (CONTENDED.has(code(error))) throw new BuyerBusyError("settling");
    throw error;
  }
}

/**
 * Builds the lock privately, then renames it into place. A POSIX rename replaces an empty
 * directory atomically and fails on one with an entry. Windows cannot rename over a directory, so
 * there an empty lock is removed first (rmdir also refuses a directory with an entry).
 */
function publish(stateDir: string, owner: LockOwner, clock: Clock, hooks: LockHooks, replaceEmpty: boolean): Stamp | undefined {
  const lock = join(stateDir, LOCK_DIR);
  const staging = join(stateDir, `${STAGING_PREFIX}${owner.token}`);
  const ownerFile = join(staging, `${OWNER_PREFIX}${owner.token}`);
  mkdirSync(staging, { mode: 0o700 });
  try {
    const fd = openSync(ownerFile, "wx", 0o600);
    try {
      hooks.afterCreate?.();
      writeSync(fd, `${JSON.stringify(owner)}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    // The lease counts from here, so a stall before the rename shortens it rather than extending it.
    const published = stamp(clock);
    const at = new Date(published.wall);
    utimesSync(ownerFile, at, at);
    hooks.beforePublish?.();
    if (replaceEmpty && process.platform === "win32") rmdirSync(lock);
    renameSync(staging, lock);
    return published;
  } catch (error) {
    // Only this acquirer's private staging directory is removed.
    rmSync(staging, { recursive: true, force: true });
    if (CONTENDED.has(code(error))) return undefined;
    throw error;
  }
}

export class BuyerLease {
  readonly stateDir: string;
  readonly token: string;
  readonly role: BuyerRole;
  readonly #clock: Clock;
  readonly #hooks: LockHooks;
  #renewed: Stamp;
  #state: "held" | "lost" | "released" = "held";

  constructor(stateDir: string, token: string, role: BuyerRole, clock: Clock, hooks: LockHooks, published: Stamp) {
    this.stateDir = stateDir;
    this.token = token;
    this.role = role;
    this.#clock = clock;
    this.#hooks = hooks;
    this.#renewed = published;
  }

  get #ownerPath(): string {
    return join(this.stateDir, LOCK_DIR, `${OWNER_PREFIX}${this.token}`);
  }

  #lose(cause?: unknown): never {
    if (this.#state === "held") this.#state = "lost";
    throw new LeaseLostError(code(cause) || undefined);
  }

  /** A vanished lock or owner file is a lost race; any other error is not, so it surfaces. Either way the lease is gone. */
  #fail(error: unknown): never {
    if (code(error) === "ENOENT" || code(error) === "ENOTDIR") this.#lose(error);
    if (this.#state === "held") this.#state = "lost";
    throw error;
  }

  #fence(now: Stamp): void {
    // Whichever clock shows more time counts, so a pause or a jump on either one fences.
    if (Math.max(now.wall - this.#renewed.wall, now.monotonic - this.#renewed.monotonic) >= FENCE_MS) this.#lose();
  }

  #check(now?: Stamp): void {
    if (this.#state !== "held") throw new LeaseLostError();
    if (now) this.#fence(now);
    let entries: string[] = [];
    try {
      entries = readdirSync(join(this.stateDir, LOCK_DIR));
    } catch (error) {
      this.#fail(error);
    }
    if (entries.length !== 1 || entries[0] !== `${OWNER_PREFIX}${this.token}`) this.#lose();
    this.#hooks.afterOwnershipCheck?.();
    // The clock is read after the contents, so time spent checking them counts against the fence.
    this.#fence(stamp(this.#clock));
  }

  /** Throws LeaseLostError unless the lock is still this holder's and was renewed within FENCE_MS. Call it before every action. */
  assertHeld(): void {
    this.#check();
  }

  /** Touches this holder's own owner file. A lost lock stays lost: nothing here can take it back. */
  renew(): void {
    const now = stamp(this.#clock);
    this.#check(now);
    this.#hooks.beforeTouch?.();
    // The file records `now`, not the time of the touch, so a renewal that stalled extends nothing.
    const at = new Date(now.wall);
    try {
      utimesSync(this.#ownerPath, at, at);
    } catch (error) {
      this.#fail(error);
    }
    this.#renewed = now;
    this.assertHeld();
  }

  /**
   * Gives the lock up once this holder has stopped acting. Only its own owner file is deleted, so a
   * lock taken over meanwhile, or a takeover barrier, is never touched.
   */
  release(): void {
    if (this.#state === "released") return;
    this.#state = "released";
    try {
      unlinkSync(this.#ownerPath);
    } catch {
      return;
    }
    this.#hooks.afterRelease?.();
    try {
      rmdirSync(join(this.stateDir, LOCK_DIR));
    } catch {
      // Another buyer already published over the empty directory; or, after a crash here, the empty
      // directory becomes stale and is replaced.
    }
  }
}

/**
 * Takes the buyer lock or throws BuyerBusyError; never returns ownership when the state is
 * ambiguous. `token` is for tests only and must never repeat: ownership is checked by token.
 */
export function acquireLease(
  stateDir: string,
  role: BuyerRole,
  options: { token?: string; clock?: Clock; hooks?: LockHooks } = {},
): BuyerLease {
  const token = options.token ?? randomUUID();
  if (!TOKEN.test(token)) throw new Error("lock token must be a short identifier");
  const clock = options.clock ?? SYSTEM_CLOCK;
  const hooks = options.hooks ?? {};
  const seen = inspectLock(stateDir, clock);
  if (seen.state === "held") throw new BuyerBusyError("held");
  if (seen.state === "unknown") throw new BuyerBusyError(seen.detail ?? "settling");
  hooks.afterInspect?.(seen.state);
  if (seen.entry) takeOverStale(stateDir, seen.entry, token, clock, hooks);
  const owner: LockOwner = { token, role, pid: process.pid, startedAt: new Date(clock.wall()).toISOString() };
  const published = publish(stateDir, owner, clock, hooks, seen.state === "stale");
  if (!published) {
    // Lost the race to publish: say what is there now.
    const now = inspectLock(stateDir, clock);
    throw new BuyerBusyError(now.state === "held" ? "held" : now.detail === "unrecognized" ? "unrecognized" : "settling");
  }
  const lease = new BuyerLease(stateDir, token, role, clock, hooks, published);
  hooks.afterPublish?.();
  try {
    // An acquirer that stalled past its fence after publishing, or was taken over meanwhile, gives up.
    lease.assertHeld();
  } catch (error) {
    lease.release();
    if (error instanceof LeaseLostError) throw new BuyerBusyError("settling");
    throw error;
  }
  return lease;
}

/**
 * For status and health checks: whether a daemon holds the lock and renewed it within FENCE_MS, so
 * it can still act. A daemon that died or stalled stops counting at its fence, not at staleness.
 */
export function daemonHoldsLock(stateDir: string, clock: Clock = SYSTEM_CLOCK): boolean {
  const seen = inspectLock(stateDir, clock);
  return seen.state === "held" && seen.owner?.role === "daemon" && (seen.age ?? Infinity) < FENCE_MS;
}

/** A one-line description of the lock for `status`. */
export function describeLock(stateDir: string, clock: Clock = SYSTEM_CLOCK): string {
  const seen = inspectLock(stateDir, clock);
  switch (seen.state) {
    case "held":
      return seen.owner ? `held by the ${seen.owner.role}` : "held";
    case "unknown":
      return seen.detail === "unrecognized" ? "unrecognized contents (inspect by hand)" : "settling";
    case "stale":
      return "stale (reclaimable)";
    case "absent":
      return "free";
  }
}
