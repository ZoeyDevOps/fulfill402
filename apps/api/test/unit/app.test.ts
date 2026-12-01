import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { healthResponseSchema, SafeError, type HealthResponse } from "@fulfill402/contracts";
import type { SchemaStatus } from "@fulfill402/db";
import { createLogger } from "@fulfill402/runtime";
import { createApp } from "../../src/app.ts";
import { createHealthProbe } from "../../src/health.ts";
import { isLoopbackPeer } from "../../src/lab.ts";

const dist = mkdtempSync(join(tmpdir(), "f402-dist-"));
mkdirSync(join(dist, "assets"));
writeFileSync(join(dist, "index.html"), "<!doctype html><title>shell</title>");
writeFileSync(join(dist, "assets", "app.js"), "console.log('asset')");
writeFileSync(join(dist, ".env"), "SECRET=1");

const body: HealthResponse = {
  service: "fulfill402-api",
  status: "ready",
  milestone: "M7",
  paymentMode: "simulated",
  paymentsLabel: "SIMULATED PAYMENTS",
  capabilities: { purchases: "simulated_admission", execution: "durable" },
  database: "ok",
  schema: { compatible: true, version: 3, queue: "compatible" },
  checkedAt: new Date().toISOString(),
};

let server: Server;
let base: string;
let healthCalls = 0;
const silent = createLogger("api-test", "fatal", { write: () => undefined });
const reachablePool = { query: async () => ({ rows: [{ "?column?": 1 }] }) } as unknown as pg.Pool;
const schemaStatus: SchemaStatus = { serverVersion: "17.0", schemaVersion: 3, queue: "compatible" };

beforeAll(async () => {
  const app = createApp({
    health: async () => {
      healthCalls += 1;
      return { status: 200, body };
    },
    webDistDir: dist,
    logger: silent,
  });
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  rmSync(dist, { recursive: true, force: true });
});

describe("M1 HTTP surface", () => {
  it("serves the health contract without caching", async () => {
    const response = await fetch(`${base}/api/health`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-powered-by")).toBeNull();
    expect(healthResponseSchema.parse(await response.json())).toEqual(body);
  });

  it("has no route beyond health under /api, and none touches the probe", async () => {
    const before = healthCalls;
    for (const [method, path] of [
      ["POST", "/api/orders"],
      ["GET", "/api/orders/00000000-0000-0000-0000-000000000000/result"],
      ["POST", "/api/runs"],
      ["POST", "/api/session"],
      ["GET", "/api/runs/x/events"],
      ["POST", "/api/runs/x/scenarios/crash-worker"],
    ] as const) {
      const response = await fetch(`${base}${path}`, { method });
      expect(response.status, `${method} ${path}`).toBe(404);
      expect(await response.json()).toEqual({ error: "not_found" });
    }
    const post = await fetch(`${base}/api/health`, { method: "POST" });
    expect(post.status).toBe(405);
    expect(healthCalls).toBe(before);
  });

  it("serves the built shell with a restrictive content security policy", async () => {
    for (const path of ["/", "/runs/abc"]) {
      const response = await fetch(`${base}${path}`);
      expect(response.status).toBe(200);
      expect(await response.text()).toContain("<title>shell</title>");
      expect(response.headers.get("content-security-policy")).toContain("default-src 'self'");
      expect(response.headers.get("x-frame-options")).toBe("DENY");
    }
    expect((await fetch(`${base}/assets/app.js`)).status).toBe(200);
    expect((await fetch(`${base}/assets/missing.js`)).status).toBe(404);
  });

  it("does not serve dotfiles or paths outside the dist directory", async () => {
    // A dotfile is never served; the path falls through to the app shell.
    expect(await (await fetch(`${base}/.env`)).text()).not.toContain("SECRET=1");
    for (const path of [
      "/..%2f..%2fetc%2fpasswd",
      "/assets/..%2f..%2f..%2fpackage.json",
      "/%2e%2e/%2e%2e/etc/passwd",
    ]) {
      const response = await fetch(`${base}${path}`);
      expect(await response.text()).not.toMatch(/root:|"name":/);
    }
    expect((await fetch(`${base}/%E0%A4%A`)).status).toBe(400);
  });

  it("refuses to start without built assets", () => {
    expect(() =>
      createApp({ health: async () => ({ status: 200, body }), webDistDir: join(dist, "missing"), logger: silent }),
    ).toThrow(SafeError);
  });
});

describe("M4 lab controls surface", () => {
  it("does not exist unless the runtime enables lab controls", async () => {
    for (const path of [
      "/api/lab/runs/00000000-0000-4000-8000-000000000000/scenarios/crash-worker",
      "/api/lab/runs/x/controls",
    ]) {
      const response = await fetch(`${base}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      expect(response.status).toBe(404);
    }
  });

  it("accepts only a loopback peer address, never a forwarded header", () => {
    expect(["127.0.0.1", "::1", "::ffff:127.0.0.1"].every(isLoopbackPeer)).toBe(true);
    expect(
      [undefined, "", "10.0.0.2", "172.17.0.1", "::ffff:10.0.0.2", "127.0.0.2", "localhost"].some(isLoopbackPeer),
    ).toBe(false);
  });
});

describe("API capability notice", () => {
  it("the real health probe reports the shipped capabilities", async () => {
    const { status, body: real } = await createHealthProbe(reachablePool, schemaStatus, "simulated")();
    expect(status).toBe(200);
    expect(real.capabilities).toEqual({ purchases: "simulated_admission", execution: "durable" });
  });

  it("the stubbed health fixture is what the real probe returns", async () => {
    const { body: real } = await createHealthProbe(reachablePool, schemaStatus, "simulated")();
    expect(healthResponseSchema.parse(real)).toEqual(real);
    expect({ ...real, checkedAt: body.checkedAt }).toEqual(body);
  });

  it("the real health probe fails closed, with the same capabilities, when the database ping fails", async () => {
    const downPool = {
      query: async () => {
        throw new Error("connection refused");
      },
    } as unknown as pg.Pool;
    const { status, body: real } = await createHealthProbe(downPool, schemaStatus, "simulated")();
    expect(status).toBe(503);
    expect(healthResponseSchema.parse(real)).toMatchObject({ status: "unavailable", database: "unreachable" });
    expect(real.capabilities).toEqual({ purchases: "simulated_admission", execution: "durable" });
  });
});
