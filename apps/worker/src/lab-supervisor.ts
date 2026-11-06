import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  cancelControl,
  claimKill,
  controlApplied,
  consumeControl,
  parkedWorkers,
  pendingControls,
  recordExit,
  retireObsoleteBarriers,
  type createPool,
  type ObservedExit,
  type ParkedWorker,
} from "@fulfill402/db";

type Pool = ReturnType<typeof createPool>;

/** One child of this supervisor. `owner` (boot token + sequence) is persisted with every barrier the child records. */
export interface SupervisedChild {
  process: ChildProcess;
  sequence: number;
  owner: string;
}

/** A per-supervisor-process token; with the child sequence it names exactly one child, across restarts. */
export function newBootToken(): string {
  return `w${randomBytes(6).toString("hex")}`;
}

export interface LabSupervisorOptions {
  pool: Pool;
  current(): SupervisedChild | undefined;
  startChild(): Promise<SupervisedChild>;
  /** Replaceable so tests can make the exit record fail. */
  recordExit?: typeof recordExit;
  /** Replaceable so tests can make a committed claim lose its acknowledgement. */
  claimKill?: typeof claimKill;
  onKilled?(parked: ParkedWorker, exit: ObservedExit): void;
  onStarted?(child: SupervisedChild): void;
}

function alive(child: SupervisedChild | undefined): child is SupervisedChild {
  return child !== undefined && child.process.exitCode === null && child.process.signalCode === null;
}

/**
 * The supervisor's two fixed lab commands (ADR-053). A kill needs a barrier whose persisted owner is
 * the live current child; any other unreleased worker barrier is obsolete and is retired (released,
 * its command cancelled, both recorded), never used against another child. The kill is claimed in
 * the database before the signal, and the observed exit is kept in memory until its idempotent
 * record succeeds; no other command is applied while an exit is unrecorded.
 */
export class LabSupervisor {
  readonly #options: LabSupervisorOptions;
  readonly #record: typeof recordExit;
  readonly #claim: typeof claimKill;
  readonly #killed = new WeakSet<ChildProcess>();
  #unrecorded: { parked: ParkedWorker; exit: ObservedExit } | undefined;

  constructor(options: LabSupervisorOptions) {
    this.#options = options;
    this.#record = options.recordExit ?? recordExit;
    this.#claim = options.claimKill ?? claimKill;
  }

  /** Whether this child's exit was caused by a crash_worker control (an expected exit). */
  killedByControl(process: ChildProcess): boolean {
    return this.#killed.has(process);
  }

  /** An exit observed but not yet persisted (retried by every pass until it is). */
  get unrecordedExit(): ObservedExit | undefined {
    return this.#unrecorded?.exit;
  }

  /** At startup, before any child exists: every unreleased worker barrier belongs to a child that is gone. */
  async reconcileStartup(): Promise<number> {
    return retireObsoleteBarriers(this.#options.pool, null);
  }

  async pass(): Promise<void> {
    const { pool } = this.#options;
    if (this.#unrecorded) {
      await this.#record(pool, this.#unrecorded.parked, this.#unrecorded.exit);
      this.#unrecorded = undefined;
    }
    const current = this.#options.current();
    await retireObsoleteBarriers(pool, alive(current) ? current.owner : null);
    if (alive(current)) {
      const parked = (await parkedWorkers(pool)).find(barrier => barrier.owner === current.owner);
      if (parked) await this.#kill(current, parked);
    }
    for (const { runId } of await pendingControls(pool, "restart_recover")) {
      if (alive(this.#options.current())) {
        await cancelControl(pool, runId, "restart_recover", "supervisor", "child_running");
        continue;
      }
      const started = await this.#options.startChild();
      await consumeControl(pool, runId, "restart_recover", "supervisor", { childPid: started.process.pid!, childSequence: started.sequence });
      this.#options.onStarted?.(started);
    }
  }

  async #kill(child: SupervisedChild, parked: ParkedWorker): Promise<void> {
    const { pool } = this.#options;
    const pid = child.process.pid!;
    let claimed: boolean;
    try {
      claimed = await this.#claim(pool, parked, { childPid: pid, childSequence: child.sequence, owner: child.owner });
    } catch (error) {
      // A lost commit acknowledgement is indistinguishable from a rollback at this point, so the command
      // decides: APPLIED means the kill is committed and abandoning it would park this child for ever
      // (no later pass selects APPLIED commands, and release and timeout both refuse it).
      if (!(await controlApplied(pool, parked.commandId))) throw error;
      claimed = true;
    }
    if (!claimed) return;
    this.#killed.add(child.process);
    const target = child.process;
    // The claim awaited the database: the exit may already have happened, in which case it is what is recorded.
    const exited: Promise<[number | null, NodeJS.Signals | null]> = target.exitCode !== null || target.signalCode !== null
      ? Promise.resolve([target.exitCode, target.signalCode])
      : (once(target, "exit") as Promise<[number | null, NodeJS.Signals | null]>);
    target.kill("SIGKILL");
    const [exitCode, exitSignal] = await exited;
    // Stamped here, before any database work: this is the instant recovery is measured from.
    const observedAt = new Date().toISOString();
    this.#unrecorded = { parked, exit: { childPid: pid, childSequence: child.sequence, owner: child.owner, exitCode, exitSignal, observedAt } };
    await this.#record(pool, parked, this.#unrecorded.exit);
    const recorded = this.#unrecorded;
    this.#unrecorded = undefined;
    this.#options.onKilled?.(recorded.parked, recorded.exit);
  }
}
