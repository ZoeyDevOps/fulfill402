// One buyer process for the lock interleaving tests, run by lock-lab.ts as a separate Node process.
// argv: <stateDir> <controlDir> <name> <plan JSON>. Wall and monotonic time come from <controlDir>/wall
// and <controlDir>/monotonic, which only the test advances, so every judgment of staleness and
// fencing is deterministic. At each pause the process writes <name>.at.<point> and blocks until
// <name>.go.<point> exists. A pause point is a hook name (its first call) or `<hook>#<n>` (its n-th
// call, with the point named `<hook>-<n>`). A buyer whose acquire fails skips its remaining steps, waits
// included, so a test never waits on a buyer that has already lost.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { acquireLease, BuyerBusyError, LeaseLostError, type BuyerLease, type BuyerRole, type Clock, type LockHooks } from "../../src/state.ts";

export type HookName = keyof LockHooks;
export type Step = "acquire" | "assert" | "renew" | "release" | "wait";
export interface Plan {
  role?: BuyerRole;
  token?: string;
  pauseAt?: (HookName | `${HookName}#${number}`)[];
  steps: Step[];
}
export interface StepResult {
  step: Step;
  outcome: "ok" | "lost" | "skipped" | `busy:${string}` | `error:${string}`;
}

const [stateDir, controlDir, name, planJson] = process.argv.slice(2) as [string, string, string, string];
const plan = JSON.parse(planJson) as Plan;
const sleeper = new Int32Array(new SharedArrayBuffer(4));
const read = (name: string) => () => Number(readFileSync(join(controlDir, name), "utf8"));
const clock: Clock = { wall: read("wall"), monotonic: read("monotonic") };

function pause(point: string): void {
  writeFileSync(join(controlDir, `${name}.at.${point}`), "");
  const deadline = Date.now() + 60_000;
  while (!existsSync(join(controlDir, `${name}.go.${point}`))) {
    if (Date.now() > deadline) process.exit(9);
    Atomics.wait(sleeper, 0, 0, 5);
  }
}

const hooks: LockHooks = {};
const pauses = new Set<string>(plan.pauseAt ?? []);
for (const hook of new Set([...pauses].map(point => point.split("#")[0] as HookName))) {
  let calls = 0;
  hooks[hook] = () => {
    calls += 1;
    if (calls === 1 && pauses.has(hook)) pause(hook);
    else if (pauses.has(`${hook}#${calls}`)) pause(`${hook}-${calls}`);
  };
}

const results: StepResult[] = [];
let lease: BuyerLease | undefined;
let acquireFailed = false;
plan.steps.forEach((step, index) => {
  if (acquireFailed) {
    results.push({ step, outcome: "skipped" });
    return;
  }
  try {
    if (step === "wait") pause(`wait${index}`);
    else if (step === "acquire") lease = acquireLease(stateDir, plan.role ?? "cli", { clock, hooks, ...(plan.token ? { token: plan.token } : {}) });
    else if (!lease) throw new Error("no lease");
    else if (step === "assert") lease.assertHeld();
    else if (step === "renew") lease.renew();
    else lease.release();
    results.push({ step, outcome: "ok" });
  } catch (error) {
    if (step === "acquire") acquireFailed = true;
    if (error instanceof BuyerBusyError) results.push({ step, outcome: `busy:${error.reason}` });
    else if (error instanceof LeaseLostError) results.push({ step, outcome: "lost" });
    else results.push({ step, outcome: `error:${(error as Error).message}` });
  }
});
process.stdout.write(`${JSON.stringify(results)}\n`);
