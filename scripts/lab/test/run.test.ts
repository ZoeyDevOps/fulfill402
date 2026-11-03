import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSimulatedRun, fixtureHash } from "../lib/operator.ts";

/**
 * lab:run against a local stand-in of the API's session and run routes. The real routes are
 * exercised by the API integration tests; here the wrapper's settings, output and credential
 * handling are checked without Docker or a database.
 */
const RUN = fileURLToPath(new URL("../run.ts", import.meta.url));
const CODE = "6d".repeat(16);
const RUN_ID = "22222222-2222-4222-8222-222222222222";
const COOKIE = `f402_session=f402_session_${"7e".repeat(32)}`;
const scratch = mkdtempSync(join(tmpdir(), "f402-lab-run-"));
const seen: { method: string; path: string; origin: string | undefined; cookie: string | undefined; body: string }[] = [];
let server: Server;
let port: number;
let active = false;

function body(req: IncomingMessage): Promise<string> {
  return new Promise(resolve => {
    let text = "";
    req.on("data", chunk => (text += chunk));
    req.on("end", () => resolve(text));
  });
}

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const text = await body(req);
    seen.push({ method: req.method!, path: req.url!, origin: req.headers.origin, cookie: req.headers.cookie, body: text });
    res.setHeader("content-type", "application/json");
    if (req.method === "POST" && req.url === "/api/session") {
      if (JSON.parse(text).code !== CODE) return void res.writeHead(401).end('{"error":"unauthorized"}');
      res.setHeader("set-cookie", `${COOKIE}; Path=/api; HttpOnly; SameSite=Strict`);
      return void res.writeHead(201).end('{"role":"operator"}');
    }
    if (req.method === "POST" && req.url === "/api/runs" && req.headers.cookie === COOKIE) {
      if (active) return void res.writeHead(409).end(JSON.stringify({ error: "active_run_exists", runId: RUN_ID }));
      active = true;
      return void res.writeHead(201).end(JSON.stringify({ runId: RUN_ID, seq: 1 }));
    }
    if (req.method === "DELETE" && req.url === "/api/session") return void res.writeHead(204).end();
    res.writeHead(404).end('{"error":"not_found"}');
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise(resolve => server.close(resolve));
  rmSync(scratch, { recursive: true, force: true });
});

function lab(name: string, code = CODE): string {
  const local = join(scratch, name);
  mkdirSync(join(local, "lab", "secrets"), { recursive: true });
  writeFileSync(join(local, "lab", "compose.env"), `F402_HOST_PORT=${port}\nPAYMENTS_MODE=simulated\n`);
  writeFileSync(join(local, "lab", "secrets", "operator_bootstrap_code"), `${code}\n`);
  return local;
}

function run(local: string, args: string[] = []): Promise<{ code: number | null; output: string }> {
  const child = spawn(process.execPath, [RUN, ...args], { env: { PATH: process.env["PATH"] ?? "", F402_LOCAL_DIR: local }, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", chunk => (output += chunk));
  child.stderr.on("data", chunk => (output += chunk));
  return new Promise(resolve => child.on("close", code => resolve({ code, output })));
}

describe("lab:run", () => {
  it("creates the run as the operator, then reports the active run, and never prints a credential", async () => {
    const local = lab("ok");
    const first = await run(local);
    expect(first.code).toBe(0);
    expect(first.output).toContain(`Created simulated run ${RUN_ID}`);
    expect(first.output).toContain(`pnpm lab:buyer purchase --run ${RUN_ID}`);
    const second = await run(local);
    expect(second.code).toBe(0);
    expect(second.output).toContain(`A simulated run is already active: ${RUN_ID}`);
    for (const output of [first.output, second.output]) {
      expect(output).not.toContain(CODE);
      expect(output).not.toContain("f402_session_");
    }
    const origin = `http://127.0.0.1:${port}`;
    const runs = seen.filter(request => request.path === "/api/runs");
    expect(runs.every(request => request.origin === origin && request.cookie === COOKIE)).toBe(true);
    expect(JSON.parse(runs[0]!.body)).toEqual({ paymentMode: "simulated", fixtureHash: fixtureHash() });
    // Every session it opened was revoked again.
    expect(seen.filter(request => request.method === "DELETE").length).toBe(seen.filter(request => request.path === "/api/session" && request.method === "POST").length);
  });

  it("explains a refused code, missing settings and an unreachable API without echoing values", async () => {
    const refused = await run(lab("refused", "8f".repeat(16)));
    expect(refused.code).toBe(1);
    expect(refused.output).toContain("refused the operator bootstrap code");
    expect(refused.output).not.toContain("8f8f8f");
    const missing = await run(join(scratch, "nothing-here"));
    expect(missing.code).toBe(1);
    expect(missing.output).toContain("run pnpm lab:init first");
    expect(await createSimulatedRun({ origin: "http://127.0.0.1:1", code: CODE, fixtureHash: fixtureHash() })).toEqual({ kind: "failed", reason: "unreachable" });
    expect((await run(lab("args"), ["--run", RUN_ID])).code).toBe(2);
  });
});
