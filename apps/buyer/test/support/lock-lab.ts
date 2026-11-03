import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { inspectLock, type Clock, type LockInspection } from "../../src/state.ts";
import type { Plan, StepResult } from "./lock-child.ts";

const CHILD = fileURLToPath(new URL("./lock-child.ts", import.meta.url));

export interface Buyer {
  /** Resolves once the process is paused at the point (a hook name, or `wait<step index>`). */
  reached(point: string): Promise<void>;
  /** Lets a paused process continue past the point. */
  go(point: string): void;
  /** The outcome of every step, once the process has exited normally. */
  results: Promise<StepResult[]>;
  /** Ends the process abruptly, the way a crash or `docker kill` would. */
  crash(): Promise<void>;
}

async function until(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

/**
 * A state directory, shared wall and monotonic clocks that move only when the test says so, and buyer
 * processes that pause at chosen points. Each interleaving is therefore an exact order of events, not
 * a timing guess. `now` moves both clocks together; `wall` and `monotonic` move one alone.
 */
export class LockLab {
  readonly root = mkdtempSync(join(tmpdir(), "f402-lock-"));
  readonly stateDir = join(this.root, "state");
  readonly control = join(this.root, "control");
  readonly clock: Clock = { wall: () => this.#wall, monotonic: () => this.#monotonic };
  readonly #children = new Set<ChildProcess>();
  #wall = 0;
  #monotonic = 0;
  #names = 0;

  constructor() {
    mkdirSync(join(this.stateDir, "journal"), { recursive: true });
    mkdirSync(this.control);
    // Start at the real time, so mtimes the operating system sets on its own are close to it.
    this.wall = Math.floor(Date.now() / 1000) * 1000;
    this.monotonic = 1_000_000;
  }

  get now(): number {
    return this.#wall;
  }

  /** Sets both clocks; the monotonic clock moves by the same amount as the wall clock. */
  set now(ms: number) {
    this.monotonic = this.#monotonic + (ms - this.#wall);
    this.wall = ms;
  }

  get wall(): number {
    return this.#wall;
  }

  set wall(ms: number) {
    this.#wall = ms;
    this.#write("wall", ms);
  }

  get monotonic(): number {
    return this.#monotonic;
  }

  set monotonic(ms: number) {
    this.#monotonic = ms;
    this.#write("monotonic", ms);
  }

  /** Written whole and renamed into place, so a buyer never reads a half-written time. */
  #write(name: string, ms: number): void {
    const temporary = join(this.control, `${name}.next`);
    writeFileSync(temporary, String(ms));
    renameSync(temporary, join(this.control, name));
  }

  advance(ms: number): void {
    this.now = this.now + ms;
  }

  inspect(): LockInspection {
    return inspectLock(this.stateDir, this.clock);
  }

  /** Names of the lock's entries, or null when there is no lock directory. */
  lockEntries(): string[] | null {
    const lock = join(this.stateDir, "buyer.lock");
    return existsSync(lock) ? readdirSync(lock).sort() : null;
  }

  /** Everything in the state directory other than the journal and the lock (leftover staging, for example). */
  strays(): string[] {
    return readdirSync(this.stateDir).filter(name => name !== "journal" && name !== "buyer.lock");
  }

  start(plan: Plan): Buyer {
    const name = `b${(this.#names += 1)}`;
    const child = spawn(process.execPath, [CHILD, this.stateDir, this.control, name, JSON.stringify(plan)], {
      stdio: ["ignore", "pipe", "pipe"],
      shell: false,
    });
    this.#children.add(child);
    let stdout = "";
    let stderr = "";
    child.stdout!.on("data", chunk => (stdout += chunk));
    child.stderr!.on("data", chunk => (stderr += chunk));
    const exited = new Promise<number | null>(resolve =>
      child.on("close", code => {
        this.#children.delete(child);
        resolve(code);
      }),
    );
    const results = exited.then(code => {
      if (code !== 0) throw new Error(`buyer ${name} exited ${code}: ${stderr}`);
      return JSON.parse(stdout) as StepResult[];
    });
    results.catch(() => undefined);
    return {
      reached: point => until(() => existsSync(join(this.control, `${name}.at.${point}`)) || child.exitCode !== null, `${name} at ${point}`).then(() => {
        if (!existsSync(join(this.control, `${name}.at.${point}`))) throw new Error(`buyer ${name} exited before ${point}: ${stderr}`);
      }),
      go: point => writeFileSync(join(this.control, `${name}.go.${point}`), ""),
      results,
      crash: async () => {
        child.kill("SIGKILL");
        await exited;
      },
    };
  }

  /** Runs a plan with no pauses to completion. */
  run(plan: Plan): Promise<StepResult[]> {
    return this.start(plan).results;
  }

  writeJournal(files: Record<string, string>): void {
    for (const [file, content] of Object.entries(files)) writeFileSync(join(this.stateDir, "journal", file), content);
  }

  readJournal(): Record<string, string> {
    const dir = join(this.stateDir, "journal");
    return Object.fromEntries(readdirSync(dir).map(file => [file, readFileSync(join(dir, file), "utf8")]));
  }

  async dispose(): Promise<void> {
    for (const child of this.#children) child.kill("SIGKILL");
    await until(() => this.#children.size === 0, "buyer processes to exit");
    // Retries cover a scanner briefly holding a file just written on Windows.
    rmSync(this.root, { recursive: true, force: true, maxRetries: 10 });
  }
}

/** Outcomes of the steps of one buyer, as a compact list for assertions. */
export function outcomes(results: StepResult[]): string[] {
  return results.map(result => `${result.step}:${result.outcome}`);
}
