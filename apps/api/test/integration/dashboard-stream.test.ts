import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { setImmediate as tick } from "node:timers/promises";
import type { Request, Response, NextFunction } from "express";
import express from "express";
import { afterAll, beforeAll, expect, it } from "vitest";
import type pg from "pg";
import { createPool, createRun, withRunTransaction } from "@fulfill402/db";
import { createMigratedTestDatabase, type TestDatabase } from "@fulfill402/db/testing";
import { DATASET_SHA256 } from "@fulfill402/contracts";
import { createStreamRegistry, mountDashboard } from "../../src/dashboard.ts";

/**
 * M5 review round 2, finding 3: the response-close listener was registered after `await`ing the run lookup,
 * so a client that disconnected during that query left the stream registered and the handler polling a dead
 * connection for ever. The polling catch does not unregister anything — it ends the response and relies on a
 * later "close", which does not repeat — and a write to a destroyed response can return false without
 * throwing, so that catch may never run at all.
 *
 * The test uses a barrier, not a timer: the run lookup is held until after the synthetic close, and the socket
 * stays alive so no later real close can mask the broken ordering. Socket-teardown timing was tried three
 * times and never reproduced it; the ordering is what decides.
 */
let db: TestDatabase;
let pool: pg.Pool;
let runId: string;

beforeAll(async () => {
  db = await createMigratedTestDatabase();
  pool = createPool(db.runtime, { applicationName: "m5-stream-disconnect", max: 4 });
  runId = (await createRun(pool, { paymentMode: "simulated", fixtureHash: DATASET_SHA256 })).runId;
  await withRunTransaction(pool, runId, tx => tx.appendEvent({ eventType: "order.intent_created", entityType: "order",
    entityId: "order-1", actor: "api", data: {} as never }));
});

afterAll(async () => {
  await pool.end();
  await db.drop();
});

it("does not start delivery after the client closes during the run lookup", async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let eventReads = 0;

  // Real SQL, but the lookup's result is held until the test has emitted the close.
  const gated = {
    async query(sql: string, values?: unknown[]) {
      if (sql.includes("FROM app.demo_runs WHERE id = $1")) {
        const result = await pool.query(sql, values);
        entered.resolve();
        await release.promise;
        return result;
      }
      if (sql.includes("FROM app.events")) eventReads += 1;
      return pool.query(sql, values);
    },
  } as unknown as pg.Pool;

  const app = express();
  const streams = createStreamRegistry();
  let response: Response | undefined;
  app.use((_req: Request, res: Response, next: NextFunction) => { response = res; next(); });
  // `mountDashboard` mounts /runs/:runId/events on the router it is given; there is no /api prefix here.
  mountDashboard(app, {
    pool: gated,
    auth: { operator: (_req: Request, _res: Response, next: NextFunction) => next() } as never,
    labEnabled: true,
    streams,
    pollMs: 20,
  });

  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as AddressInfo).port;
  const controller = new AbortController();
  const request = fetch(`http://127.0.0.1:${port}/runs/${runId}/events`, { signal: controller.signal }).catch(() => undefined);

  try {
    // Reaching the lookup proves the request hit this handler rather than a 404.
    await entered.promise;
    expect(response).toBeDefined();

    // Under the old ordering the handler misses this close, registers afterwards, writes to the still-live
    // socket and starts reading events. With the fix it returns before delivery.
    response!.emit("close");
    release.resolve();
    await tick();

    expect(streams.size).toBe(0);
    expect(eventReads).toBe(0);
  } finally {
    release.resolve();
    streams.closeAll();
    controller.abort();
    server.closeAllConnections();
    await request;
    await new Promise<void>(done => server.close(() => done()));
  }
});
