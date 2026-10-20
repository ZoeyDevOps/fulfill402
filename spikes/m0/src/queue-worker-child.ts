// Child process for the queue spike. Started with child_process.fork() and run
// directly by Node 24 (type stripping); the parent kills, stops, or releases it.
import pg from "pg";
import { PgBoss } from "pg-boss";
import { BOSS_SCHEMA } from "./queue-config.ts";
import { claimGeneration, publishResult } from "./queue-domain.ts";

type Command = { type: "continue" } | { type: "fail" } | { type: "shutdown" };

const connectionString = process.env.DATABASE_URL;
const queue = process.env.QUEUE_NAME;
const pollingIntervalSeconds = Number(process.env.POLLING_INTERVAL_SECONDS ?? "0.5");
if (!connectionString || !queue || !process.send) {
  throw new Error("queue worker child needs DATABASE_URL, QUEUE_NAME and an IPC channel");
}

function send(message: Record<string, unknown>): void {
  process.send?.({ ...message, pid: process.pid, at: Date.now() });
}

let gate: ((command: Command) => void) | undefined;
const boss = new PgBoss({ connectionString, schema: BOSS_SCHEMA, supervise: false, migrate: false, schedule: false });
const pool = new pg.Pool({ connectionString, max: 4 });

process.on("message", async (command: Command) => {
  if (command.type === "shutdown") {
    await boss.stop({ graceful: false, close: true }).catch(() => undefined);
    await pool.end().catch(() => undefined);
    process.exit(0);
  }
  const release = gate;
  gate = undefined;
  release?.(command);
});

boss.on("error", error => send({ type: "boss_error", message: error.message }));
await boss.start();

await boss.work<{ orderId: string }>(queue, { batchSize: 1, pollingIntervalSeconds }, async ([job]) => {
  if (!job) return;
  const claim = await claimGeneration(pool, job.data.orderId, job.id, job.retryCount);
  if (claim.kind === "already_completed") {
    send({ type: "skipped_completed", jobId: job.id, retryCount: job.retryCount });
    return { outcome: "already_completed" };
  }
  send({ type: "claimed", jobId: job.id, retryCount: job.retryCount, generation: claim.generation });

  // Named checkpoint: worker_after_claim. Wait for the parent's decision.
  const command = await new Promise<Command>(resolve => {
    gate = resolve;
  });
  if (command.type === "fail") {
    send({ type: "failing", jobId: job.id, retryCount: job.retryCount, generation: claim.generation });
    throw new Error("injected attempt failure");
  }
  const outcome = await publishResult(pool, job.data.orderId, claim.generation);
  send({ type: "published", jobId: job.id, retryCount: job.retryCount, generation: claim.generation, outcome });
  return { outcome };
});

send({ type: "ready" });
