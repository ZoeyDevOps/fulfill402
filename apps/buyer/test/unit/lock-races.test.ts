import { mkdirSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEvidenceLog } from "@fulfill402/contracts/evidence";
import { daemonHoldsLock, FENCE_MS, LOCK_DIR, STALE_MS } from "../../src/state.ts";
import { LockLab, outcomes } from "../support/lock-lab.ts";

/**
 * The buyer lock under concurrent, stalled and crashed buyer processes. Every buyer is its own Node
 * process; pauses at fixed points and shared clocks that move only when the test advances them
 * make each interleaving exact and repeatable.
 */
const evidence = createEvidenceLog("buyer-lock");
// A POSIX rename replaces an empty directory; Windows refuses to rename over any directory.
const RENAME_REPLACES_EMPTY_DIR = process.platform !== "win32";
const SYMLINKS = process.platform !== "win32";
const JOURNAL = { "0001.json": '{"entry":1}\n', "sentinel.json": '{"sentinel":true}\n' };
let lab: LockLab;

beforeEach(() => {
  lab = new LockLab();
  lab.writeJournal(JOURNAL);
});

afterEach(async () => {
  try {
    // No interleaving may read, rewrite or delete journal files.
    expect(lab.readJournal()).toEqual(JOURNAL);
  } finally {
    await lab.dispose();
  }
});

afterAll(() => evidence.flush());

function setMtime(path: string, ms: number): void {
  utimesSync(path, new Date(ms), new Date(ms));
}

describe("publication (review finding M1-R2)", () => {
  it("never shows a lock that is created but not yet written: the first starter to publish wins, the other fails", async () => {
    // The reviewed race: A pauses right after its exclusive create, before writing anything.
    const a = lab.start({ pauseAt: ["afterCreate"], steps: ["acquire"] });
    await a.reached("afterCreate");
    expect(lab.lockEntries()).toBeNull();
    const b = await lab.run({ token: "second", steps: ["acquire"] });
    expect(outcomes(b)).toEqual(["acquire:ok"]);
    a.go("afterCreate");
    expect(outcomes(await a.results)).toEqual(["acquire:busy:held"]);
    expect(lab.inspect()).toMatchObject({ state: "held", owner: { token: "second" } });
    expect(lab.strays()).toEqual([]);
    evidence.record("r2_paused_after_create", { firstAcquired: false, secondAcquired: true, holder: "second" });
  });

  it("treats a published lock as held before its acquirer even returns", async () => {
    const a = lab.start({ token: "first", pauseAt: ["afterPublish"], steps: ["acquire", "assert"] });
    await a.reached("afterPublish");
    expect(outcomes(await lab.run({ steps: ["acquire"] }))).toEqual(["acquire:busy:held"]);
    a.go("afterPublish");
    expect(outcomes(await a.results)).toEqual(["acquire:ok", "assert:ok"]);
    expect(lab.inspect()).toMatchObject({ state: "held", owner: { token: "first" } });
    evidence.record("r2_paused_after_publish", { firstAcquired: true, secondAcquired: false });
  });

  it("lets exactly one of several starters publish when all are ready at once", async () => {
    const buyers = [1, 2, 3, 4].map(() => lab.start({ pauseAt: ["beforePublish"], steps: ["acquire"] }));
    for (const buyer of buyers) await buyer.reached("beforePublish");
    for (const buyer of buyers) buyer.go("beforePublish");
    const results = (await Promise.all(buyers.map(buyer => buyer.results))).map(result => outcomes(result)[0]);
    expect(results.filter(result => result === "acquire:ok")).toHaveLength(1);
    expect(results.filter(result => result === "acquire:busy:held")).toHaveLength(3);
    expect(lab.strays()).toEqual([]);
    evidence.record("simultaneous_publication", { starters: 4, acquired: 1 });
  });

  it("never treats a fresh empty owner file or empty lock directory as stale", async () => {
    const lock = join(lab.stateDir, LOCK_DIR);
    mkdirSync(lock);
    writeFileSync(join(lock, "owner-halfwritten"), "");
    setMtime(join(lock, "owner-halfwritten"), lab.now);
    expect(outcomes(await lab.run({ steps: ["acquire"] }))).toEqual(["acquire:busy:held"]);
    lab.advance(STALE_MS + 1);
    expect(outcomes(await lab.run({ token: "after", steps: ["acquire", "release"] }))).toEqual(["acquire:ok", "release:ok"]);

    mkdirSync(lock);
    setMtime(lock, lab.now);
    expect(outcomes(await lab.run({ steps: ["acquire"] }))).toEqual(["acquire:busy:settling"]);
    lab.advance(STALE_MS + 1);
    expect(outcomes(await lab.run({ steps: ["acquire"] }))).toEqual(["acquire:ok"]);
    evidence.record("incomplete_lock_not_stale", { emptyOwnerFile: "held until stale", emptyDirectory: "settling until stale" });
  });

  it("gives the lock up when the acquirer stalled past its fence before returning", async () => {
    const a = lab.start({ pauseAt: ["afterPublish"], steps: ["acquire"] });
    await a.reached("afterPublish");
    lab.advance(FENCE_MS);
    a.go("afterPublish");
    expect(outcomes(await a.results)).toEqual(["acquire:busy:settling"]);
    expect(lab.lockEntries()).toBeNull();
  });
});

describe("takeover", () => {
  async function crashedHolder(): Promise<void> {
    const holder = lab.start({ token: "crashed", steps: ["acquire", "wait"] });
    await holder.reached("wait1");
    await holder.crash();
  }

  it("lets exactly one of several buyers that judged an empty lock stale publish over it", async () => {
    const lock = join(lab.stateDir, LOCK_DIR);
    mkdirSync(lock);
    setMtime(lock, lab.now - STALE_MS - 1);
    const buyers = [1, 2, 3].map(() => lab.start({ pauseAt: ["beforePublish"], steps: ["acquire", "assert"] }));
    for (const buyer of buyers) await buyer.reached("beforePublish");
    for (const buyer of buyers) buyer.go("beforePublish");
    const results = (await Promise.all(buyers.map(buyer => buyer.results))).map(result => outcomes(result).join(","));
    expect(results.filter(result => result === "acquire:ok,assert:ok")).toHaveLength(1);
    expect(lab.lockEntries()).toHaveLength(1);
    evidence.record("stale_empty_publication", { starters: 3, acquired: 1 });
  });

  it("lets exactly one of two buyers that both found the lock stale take it", async () => {
    await crashedHolder();
    lab.advance(STALE_MS + 1);
    const b = lab.start({ token: "b", pauseAt: ["afterInspect"], steps: ["acquire"] });
    const c = lab.start({ token: "c", pauseAt: ["afterInspect"], steps: ["acquire"] });
    await b.reached("afterInspect");
    await c.reached("afterInspect");
    b.go("afterInspect");
    expect(outcomes(await b.results)).toEqual(["acquire:ok"]);
    c.go("afterInspect");
    expect(outcomes(await c.results)).toEqual(["acquire:busy:settling"]);
    expect(lab.inspect()).toMatchObject({ state: "held", owner: { token: "b" } });
    evidence.record("two_takers", { acquired: 1 });
  });

  it("never lets a reclaimer that stalled after its inspection displace the lock that replaced the stale one", async () => {
    await crashedHolder();
    lab.advance(STALE_MS + 1);
    const stalled = lab.start({ pauseAt: ["afterInspect"], steps: ["acquire"] });
    await stalled.reached("afterInspect");
    const winner = lab.start({ token: "winner", steps: ["acquire", "wait", "assert", "release"] });
    await winner.reached("wait1");
    stalled.go("afterInspect");
    expect(outcomes(await stalled.results)).toEqual(["acquire:busy:settling"]);
    winner.go("wait1");
    expect(outcomes(await winner.results)).toEqual(["acquire:ok", "wait:ok", "assert:ok", "release:ok"]);
    evidence.record("stalled_reclaimer", { liveLockDisplaced: false });
  });

  it("leaves a barrier when a renewal lands during the takeover, so nobody holds the lock until the old holder's fence has passed", async () => {
    // Holder renews at +7.6 s; its touch stalls until a reclaimer has judged its +0 s mtime stale.
    const start = lab.now;
    const holder = lab.start({ token: "holder", pauseAt: ["beforeTouch"], steps: ["acquire", "wait", "renew", "assert", "wait", "assert", "release"] });
    await holder.reached("wait1");
    lab.now = start + 7600;
    holder.go("wait1");
    await holder.reached("beforeTouch");
    lab.now = start + 15_200;
    const reclaimer = lab.start({ token: "reclaimer", pauseAt: ["afterInspect"], steps: ["acquire"] });
    await reclaimer.reached("afterInspect");
    // The renewal lands: the holder is still within its fence (7.6 s since +7.6 s is under 8 s) and may act.
    holder.go("beforeTouch");
    await holder.reached("wait4");
    reclaimer.go("afterInspect");
    expect(outcomes(await reclaimer.results)).toEqual(["acquire:busy:settling"]);
    expect(lab.lockEntries()).toEqual(["barrier-reclaimer"]);
    // Nobody may take the lock while the old holder could still be acting.
    expect(outcomes(await lab.run({ steps: ["acquire"] }))).toEqual(["acquire:busy:settling"]);
    holder.go("wait4");
    expect(outcomes(await holder.results)).toEqual(["acquire:ok", "wait:ok", "renew:ok", "assert:ok", "wait:ok", "assert:lost", "release:ok"]);
    expect(lab.lockEntries()).toEqual(["barrier-reclaimer"]);
    lab.now = start + 7600 + STALE_MS;
    expect(outcomes(await lab.run({ steps: ["acquire"] }))).toEqual(["acquire:busy:settling"]);
    lab.advance(1);
    expect(outcomes(await lab.run({ token: "next", steps: ["acquire"] }))).toEqual(["acquire:ok"]);
    expect(lab.inspect()).toMatchObject({ state: "held", owner: { token: "next" } });
    evidence.record("late_renewal_barrier", { reclaimerAcquired: false, othersBlockedUntilStale: true, holderLostAfterBarrier: true });
  });

  it("keeps the barrier when the late renewal is past the fence but not yet stale", async () => {
    // Renewed at +5 s, judged again at +15.2 s: 10.2 s old, past the 8 s fence but under 15 s.
    const start = lab.now;
    const holder = lab.start({ token: "holder", pauseAt: ["beforeTouch"], steps: ["acquire", "wait", "renew"] });
    await holder.reached("wait1");
    lab.now = start + 5000;
    holder.go("wait1");
    await holder.reached("beforeTouch");
    lab.now = start + 15_200;
    const reclaimer = lab.start({ token: "reclaimer", pauseAt: ["afterInspect"], steps: ["acquire"] });
    await reclaimer.reached("afterInspect");
    holder.go("beforeTouch");
    expect(outcomes(await holder.results)).toEqual(["acquire:ok", "wait:ok", "renew:lost"]);
    reclaimer.go("afterInspect");
    expect(outcomes(await reclaimer.results)).toEqual(["acquire:busy:settling"]);
    expect(lab.lockEntries()).toEqual(["barrier-reclaimer"]);
    lab.now = start + 5000 + STALE_MS + 1;
    expect(outcomes(await lab.run({ steps: ["acquire"] }))).toEqual(["acquire:ok"]);
  });

  it.each(["afterReclaimMove", "afterReclaimCheck"] as const)(
    "makes a takeover stalled at %s back off when another buyer takes its barrier over, without touching that buyer's lock",
    async point => {
      await crashedHolder();
      lab.advance(STALE_MS + 1);
      const first = lab.start({ token: "first", pauseAt: [point], steps: ["acquire"] });
      await first.reached(point);
      // The barrier keeps the crashed holder's old mtime, so it is stale for every other buyer too.
      expect(lab.lockEntries()).toEqual(["barrier-first"]);
      const second = lab.start({ token: "second", steps: ["acquire", "wait", "assert"] });
      await second.reached("wait1");
      first.go(point);
      expect(outcomes(await first.results)).toEqual(["acquire:busy:settling"]);
      expect(lab.lockEntries()).toEqual(["owner-second"]);
      second.go("wait1");
      expect(outcomes(await second.results)).toEqual(["acquire:ok", "wait:ok", "assert:ok"]);
    },
  );

  it("makes an acquirer whose lock was already stale when it appeared give up without touching the buyer that took it", async () => {
    const late = lab.start({ token: "late", pauseAt: ["beforePublish", "afterPublish"], steps: ["acquire"] });
    await late.reached("beforePublish");
    lab.advance(STALE_MS + 1);
    late.go("beforePublish");
    await late.reached("afterPublish");
    // The lock records the time read before the stall, so it is stale the moment it appears.
    expect(lab.inspect()).toMatchObject({ state: "stale", entry: "owner-late" });
    const taker = lab.start({ token: "taker", steps: ["acquire", "wait", "assert"] });
    await taker.reached("wait1");
    late.go("afterPublish");
    expect(outcomes(await late.results)).toEqual(["acquire:busy:settling"]);
    expect(lab.lockEntries()).toEqual(["owner-taker"]);
    taker.go("wait1");
    expect(outcomes(await taker.results)).toEqual(["acquire:ok", "wait:ok", "assert:ok"]);
  });

  it("makes a holder whose renewal arrives after its owner file was taken lose the lock", async () => {
    const start = lab.now;
    const holder = lab.start({ token: "holder", pauseAt: ["beforeTouch"], steps: ["acquire", "wait", "renew", "assert", "release"] });
    await holder.reached("wait1");
    lab.now = start + 7000;
    holder.go("wait1");
    await holder.reached("beforeTouch");
    lab.now = start + STALE_MS + 1;
    const taker = lab.start({ token: "taker", steps: ["acquire", "wait", "assert"] });
    await taker.reached("wait1");
    holder.go("beforeTouch");
    expect(outcomes(await holder.results)).toEqual(["acquire:ok", "wait:ok", "renew:lost", "assert:lost", "release:ok"]);
    taker.go("wait1");
    expect(outcomes(await taker.results)).toEqual(["acquire:ok", "wait:ok", "assert:ok"]);
    expect(lab.inspect()).toMatchObject({ state: "held", owner: { token: "taker" } });
  });
});

describe("renewal and release ownership", () => {
  it("refuses to renew after the fence even though the owner file is still in place, and never touches it", async () => {
    const start = lab.now;
    const holder = lab.start({ token: "holder", steps: ["acquire", "wait", "renew", "assert", "wait", "release"] });
    await holder.reached("wait1");
    const ownerFile = join(lab.stateDir, LOCK_DIR, "owner-holder");
    lab.now = start + FENCE_MS;
    holder.go("wait1");
    await holder.reached("wait4");
    expect(lab.lockEntries()).toEqual(["owner-holder"]);
    expect(Math.round(statSync(ownerFile).mtimeMs)).toBe(start);
    // Fenced, it still releases its own file, so the next buyer need not wait for staleness.
    holder.go("wait4");
    expect(outcomes(await holder.results)).toEqual(["acquire:ok", "wait:ok", "renew:lost", "assert:lost", "wait:ok", "release:ok"]);
    expect(lab.lockEntries()).toBeNull();
    expect(outcomes(await lab.run({ steps: ["acquire"] }))).toEqual(["acquire:ok"]);
    evidence.record("renewal_after_fence", { renewed: false, ownerFileTouched: false });
  });

  it("gives a holder no extra time from a renewal that stalled before touching: it records the time it read and then fences", async () => {
    const start = lab.now;
    const holder = lab.start({ token: "holder", pauseAt: ["beforeTouch"], steps: ["acquire", "wait", "renew", "wait", "release"] });
    await holder.reached("wait1");
    lab.now = start + 7000;
    holder.go("wait1");
    await holder.reached("beforeTouch");
    // Still not stale for others (15 s exactly), but 8 s past the renewal the holder captured.
    lab.now = start + STALE_MS;
    holder.go("beforeTouch");
    await holder.reached("wait3");
    expect(Math.round(statSync(join(lab.stateDir, LOCK_DIR, "owner-holder")).mtimeMs)).toBe(start + 7000);
    holder.go("wait3");
    expect(outcomes(await holder.results)).toEqual(["acquire:ok", "wait:ok", "renew:lost", "wait:ok", "release:ok"]);
    evidence.record("stalled_renewal", { holderGainedTime: false, recordedTimeIsCapturedTime: true });
  });

  it("fences a holder by either clock alone", async () => {
    const start = { wall: lab.wall, monotonic: lab.monotonic };
    const byWall = lab.start({ token: "wall", steps: ["acquire", "wait", "assert", "release"] });
    await byWall.reached("wait1");
    lab.wall = start.wall + FENCE_MS;
    byWall.go("wait1");
    expect(outcomes(await byWall.results)).toEqual(["acquire:ok", "wait:ok", "assert:lost", "release:ok"]);

    const byMonotonic = lab.start({ token: "monotonic", steps: ["acquire", "wait", "assert", "release"] });
    await byMonotonic.reached("wait1");
    lab.monotonic = lab.monotonic + FENCE_MS;
    byMonotonic.go("wait1");
    expect(outcomes(await byMonotonic.results)).toEqual(["acquire:ok", "wait:ok", "assert:lost", "release:ok"]);
    evidence.record("fence_by_either_clock", { wallOnly: "lost", monotonicOnly: "lost" });
  });

  it("counts a stall during assertHeld's own check against the fence", async () => {
    // Call 1 of the hook is the final check inside acquire; call 2 is the assert step.
    const holder = lab.start({ pauseAt: ["afterOwnershipCheck#2"], steps: ["acquire", "assert", "release"] });
    await holder.reached("afterOwnershipCheck-2");
    lab.advance(FENCE_MS);
    holder.go("afterOwnershipCheck-2");
    expect(outcomes(await holder.results)).toEqual(["acquire:ok", "assert:lost", "release:ok"]);
  });

  it.skipIf(!SYMLINKS)("loses the lock when the touch fails although an entry with its name is still there", async () => {
    const holder = lab.start({ token: "holder", pauseAt: ["beforeTouch"], steps: ["acquire", "renew", "assert"] });
    await holder.reached("beforeTouch");
    // Fault injection: the owner file's name now points nowhere, so touching it fails.
    const ownerFile = join(lab.stateDir, LOCK_DIR, "owner-holder");
    unlinkSync(ownerFile);
    symlinkSync(join(lab.root, "missing"), ownerFile);
    holder.go("beforeTouch");
    expect(outcomes(await holder.results)).toEqual(["acquire:ok", "renew:lost", "assert:lost"]);
  });

  it("reports a daemon as healthy only within its fence, although others must wait for staleness", async () => {
    const daemon = lab.start({ role: "daemon", steps: ["acquire", "wait"] });
    await daemon.reached("wait1");
    expect(daemonHoldsLock(lab.stateDir, lab.clock)).toBe(true);
    lab.advance(FENCE_MS);
    expect(daemonHoldsLock(lab.stateDir, lab.clock)).toBe(false);
    expect(outcomes(await lab.run({ steps: ["acquire"] }))).toEqual(["acquire:busy:held"]);
    daemon.go("wait1");
    await daemon.results;
    evidence.record("daemon_health_window", { healthyUntil: "fence", takeoverAfter: "stale" });
  });

  it("treats a lock directory that vanished entirely as lost", async () => {
    const holder = lab.start({ token: "holder", steps: ["acquire", "wait", "assert", "release"] });
    await holder.reached("wait1");
    lab.advance(STALE_MS + 1);
    // Another buyer takes the stale lock over and releases it, so no lock directory remains.
    expect(outcomes(await lab.run({ token: "other", steps: ["acquire", "release"] }))).toEqual(["acquire:ok", "release:ok"]);
    expect(lab.lockEntries()).toBeNull();
    holder.go("wait1");
    expect(outcomes(await holder.results)).toEqual(["acquire:ok", "wait:ok", "assert:lost", "release:ok"]);
    expect(lab.lockEntries()).toBeNull();
  });

  it.skipIf(!SYMLINKS)("surfaces a filesystem error that is not a lost race, and stops holding the lock", async () => {
    const holder = lab.start({ token: "holder", steps: ["acquire", "wait", "assert", "assert"] });
    await holder.reached("wait1");
    // Fault injection: the lock path becomes a symlink to itself, so reading it fails with ELOOP.
    const lock = join(lab.stateDir, LOCK_DIR);
    renameSync(lock, join(lab.root, "lock-aside"));
    symlinkSync(lock, lock);
    holder.go("wait1");
    const steps = outcomes(await holder.results);
    expect(steps.slice(0, 2)).toEqual(["acquire:ok", "wait:ok"]);
    expect(steps[2]).toMatch(/^assert:error:ELOOP/);
    expect(steps[3]).toBe("assert:lost");
    unlinkSync(lock);
  });

  it("never lets a holder whose lock was taken over remove the new holder's lock", async () => {
    const start = lab.now;
    const old = lab.start({ token: "old", steps: ["acquire", "wait", "release", "assert"] });
    await old.reached("wait1");
    lab.now = start + STALE_MS + 1;
    const taker = lab.start({ token: "taker", steps: ["acquire", "wait", "assert"] });
    await taker.reached("wait1");
    old.go("wait1");
    expect(outcomes(await old.results)).toEqual(["acquire:ok", "wait:ok", "release:ok", "assert:lost"]);
    expect(lab.lockEntries()).toEqual(["owner-taker"]);
    taker.go("wait1");
    expect(outcomes(await taker.results)).toEqual(["acquire:ok", "wait:ok", "assert:ok"]);
    evidence.record("release_after_takeover", { newHolderKept: true });
  });

  it("never lets a release remove a lock published over its emptied directory", async () => {
    // A judged the lock absent before H even took it; H releases and stops with its directory empty.
    const a = lab.start({ token: "early", pauseAt: ["afterInspect"], steps: ["acquire", "wait", "assert"] });
    await a.reached("afterInspect");
    const h = lab.start({ pauseAt: ["afterRelease"], steps: ["acquire", "release"] });
    await h.reached("afterRelease");
    a.go("afterInspect");
    if (RENAME_REPLACES_EMPTY_DIR) {
      // A replaced H's empty directory atomically and now holds the lock.
      await a.reached("wait1");
    } else {
      // Windows cannot rename over a directory: A fails and never holds the lock.
      expect(outcomes(await a.results)).toEqual(["acquire:busy:settling", "wait:skipped", "assert:skipped"]);
    }
    h.go("afterRelease");
    expect(outcomes(await h.results)).toEqual(["acquire:ok", "release:ok"]);
    if (RENAME_REPLACES_EMPTY_DIR) {
      // H's empty-only removal failed on A's lock, as it must.
      expect(lab.lockEntries()).toEqual(["owner-early"]);
      expect(outcomes(await lab.run({ steps: ["acquire"] }))).toEqual(["acquire:busy:held"]);
      a.go("wait1");
      expect(outcomes(await a.results)).toEqual(["acquire:ok", "wait:ok", "assert:ok"]);
    } else {
      // H removed only its own empty directory, so the lock is free and works for the next buyer.
      expect(lab.lockEntries()).toBeNull();
      expect(outcomes(await lab.run({ token: "next", steps: ["acquire", "assert"] }))).toEqual(["acquire:ok", "assert:ok"]);
    }
    evidence.record("release_vs_publication", { releaseRemovedNewLock: false });
  });

  it("does not hand over a lock whose release is still in progress", async () => {
    const holder = lab.start({ pauseAt: ["afterRelease"], steps: ["acquire", "release"] });
    await holder.reached("afterRelease");
    expect(lab.lockEntries()).toEqual([]);
    setMtime(join(lab.stateDir, LOCK_DIR), lab.now);
    expect(outcomes(await lab.run({ steps: ["acquire"] }))).toEqual(["acquire:busy:settling"]);
    holder.go("afterRelease");
    expect(outcomes(await holder.results)).toEqual(["acquire:ok", "release:ok"]);
    expect(lab.lockEntries()).toBeNull();
    expect(outcomes(await lab.run({ steps: ["acquire"] }))).toEqual(["acquire:ok"]);
  });
});

describe("crash recovery", () => {
  it("recovers from a buyer that crashed while holding the lock, once the lock is stale", async () => {
    const holder = lab.start({ steps: ["acquire", "wait"] });
    await holder.reached("wait1");
    await holder.crash();
    lab.advance(STALE_MS);
    expect(outcomes(await lab.run({ steps: ["acquire"] }))).toEqual(["acquire:busy:held"]);
    lab.advance(1);
    expect(outcomes(await lab.run({ steps: ["acquire"] }))).toEqual(["acquire:ok"]);
  });

  it("recovers from a crash in the middle of a takeover", async () => {
    const holder = lab.start({ steps: ["acquire", "wait"] });
    await holder.reached("wait1");
    await holder.crash();
    lab.advance(STALE_MS + 1);
    const taker = lab.start({ token: "taker", pauseAt: ["afterReclaimMove"], steps: ["acquire"] });
    await taker.reached("afterReclaimMove");
    await taker.crash();
    // The barrier keeps the crashed holder's old mtime, so it is already stale.
    expect(lab.lockEntries()).toEqual(["barrier-taker"]);
    expect(outcomes(await lab.run({ token: "next", steps: ["acquire"] }))).toEqual(["acquire:ok"]);
    expect(lab.lockEntries()).toEqual(["owner-next"]);
  });

  it("recovers from a crash in the middle of a release, once the empty lock is stale", async () => {
    const holder = lab.start({ pauseAt: ["afterRelease"], steps: ["acquire", "release"] });
    await holder.reached("afterRelease");
    await holder.crash();
    setMtime(join(lab.stateDir, LOCK_DIR), lab.now);
    expect(outcomes(await lab.run({ steps: ["acquire"] }))).toEqual(["acquire:busy:settling"]);
    lab.advance(STALE_MS + 1);
    expect(outcomes(await lab.run({ steps: ["acquire"] }))).toEqual(["acquire:ok"]);
  });

  it("is not blocked by a crash while a lock was still being built privately", async () => {
    const builder = lab.start({ pauseAt: ["afterCreate"], steps: ["acquire"] });
    await builder.reached("afterCreate");
    await builder.crash();
    expect(lab.strays()).toHaveLength(1);
    expect(outcomes(await lab.run({ steps: ["acquire"] }))).toEqual(["acquire:ok"]);
    evidence.record("crash_recovery", { holder: "after stale", midTakeover: "barrier reclaimed", midRelease: "after stale", midBuild: "not blocking" });
  });
});

describe("unrecognized lock contents", () => {
  it("never takes over a lock directory it did not create, however old", async () => {
    const lock = join(lab.stateDir, LOCK_DIR);
    mkdirSync(lock);
    writeFileSync(join(lock, "owner-a"), "");
    writeFileSync(join(lock, "owner-b"), "");
    for (const name of ["owner-a", "owner-b"]) setMtime(join(lock, name), lab.now - 10 * STALE_MS);
    setMtime(lock, lab.now - 10 * STALE_MS);
    expect(outcomes(await lab.run({ steps: ["acquire"] }))).toEqual(["acquire:busy:unrecognized"]);
    rmSync(lock, { recursive: true });
    writeFileSync(lock, "");
    setMtime(lock, lab.now - 10 * STALE_MS);
    expect(outcomes(await lab.run({ steps: ["acquire"] }))).toEqual(["acquire:busy:unrecognized"]);
    evidence.record("unrecognized_contents", { takenOver: false });
  });

  it("treats a subdirectory or a symlink in place of an owner file as unrecognized, never as a lock", async () => {
    const lock = join(lab.stateDir, LOCK_DIR);
    mkdirSync(join(lock, "owner-dir"), { recursive: true });
    setMtime(join(lock, "owner-dir"), lab.now - 10 * STALE_MS);
    expect(lab.inspect()).toMatchObject({ state: "unknown", detail: "unrecognized" });
    expect(outcomes(await lab.run({ steps: ["acquire"] }))).toEqual(["acquire:busy:unrecognized"]);
    expect(lab.lockEntries()).toEqual(["owner-dir"]);
    if (SYMLINKS) {
      rmSync(lock, { recursive: true });
      mkdirSync(lock);
      symlinkSync(join(lab.root, "missing"), join(lock, "owner-link"));
      expect(outcomes(await lab.run({ steps: ["acquire"] }))).toEqual(["acquire:busy:unrecognized"]);
      // The lock itself as a symlink to a directory holding a stale-looking owner file.
      rmSync(lock, { recursive: true });
      const elsewhere = join(lab.root, "elsewhere");
      mkdirSync(elsewhere);
      writeFileSync(join(elsewhere, "owner-old"), "");
      setMtime(join(elsewhere, "owner-old"), lab.now - 10 * STALE_MS);
      symlinkSync(elsewhere, lock, "dir");
      expect(outcomes(await lab.run({ steps: ["acquire"] }))).toEqual(["acquire:busy:unrecognized"]);
      expect(readdirSync(elsewhere)).toEqual(["owner-old"]);
    }
  });
});
