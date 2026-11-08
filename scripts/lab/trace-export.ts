import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { parseComposeEnv, SECRET_SPECS } from "./lib/files.ts";
import { labPaths, display } from "./lib/paths.ts";

/**
 * pnpm trace:export -- RUN_ID [--out PATH] — downloads the run's sanitized fulfill402.trace.v1 file from
 * the running lab as the local operator (GET /api/runs/:id/export, ADR-066). The bootstrap code is
 * exchanged for a session that is revoked again afterwards; neither is printed or written. The default
 * output is under the ignored .local/traces directory. The API validates the trace before sending it;
 * run pnpm trace:validate on the file before publishing it anywhere. Exit 0 written, 1 failed, 2 usage.
 */
const USAGE = "Usage: pnpm trace:export -- RUN_ID [--out PATH]\n";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SESSION = /^(f402_session=f402_session_[0-9a-f]{64});/;
const MAX_BYTES = 5 * 1024 * 1024;

async function main(): Promise<number> {
  let runId: string;
  let out: string | undefined;
  try {
    const { values, positionals } = parseArgs({ args: process.argv.slice(2).filter(arg => arg !== "--"), options: { out: { type: "string" } }, allowPositionals: true, strict: true });
    if (positionals.length !== 1 || !UUID.test(positionals[0]!)) throw new Error("one run id");
    runId = positionals[0]!;
    out = values.out;
  } catch {
    process.stderr.write(USAGE);
    return 2;
  }
  const paths = labPaths();
  let settings: ReturnType<typeof parseComposeEnv>;
  let code: string;
  try {
    settings = parseComposeEnv(readFileSync(paths.composeEnv, "utf8"));
    code = readFileSync(join(paths.secrets, "operator_bootstrap_code"), "utf8").replace(/\r?\n$/, "");
  } catch {
    process.stderr.write("trace:export: local settings are missing; run pnpm lab:init first\n");
    return 1;
  }
  const spec = SECRET_SPECS.find(candidate => candidate.name === "operator_bootstrap_code")!;
  if ("error" in settings || !spec.pattern.test(code)) {
    process.stderr.write("trace:export: local settings are malformed; run pnpm lab:doctor\n");
    return 1;
  }
  const origin = `http://127.0.0.1:${settings.port}`;
  const target = resolve(out ?? join(paths.local, "traces", `${runId}.trace.json`));
  const headers = { "Content-Type": "application/json", Origin: origin };
  let cookie: string | undefined;
  try {
    const login = await fetch(`${origin}/api/session`, { method: "POST", headers, body: JSON.stringify({ code }), redirect: "error", signal: AbortSignal.timeout(10_000) });
    cookie = SESSION.exec(login.headers.get("set-cookie") ?? "")?.[1];
    if (login.status !== 201 || !cookie) { process.stderr.write("trace:export: the API refused the operator bootstrap code\n"); return 1; }
    const response = await fetch(`${origin}/api/runs/${runId}/export`, { headers: { Cookie: cookie }, redirect: "error", signal: AbortSignal.timeout(30_000) });
    if (response.status === 404) { process.stderr.write("trace:export: no such run\n"); return 1; }
    if (response.status !== 200) { process.stderr.write(`trace:export: the API refused the export (${response.status})\n`); return 1; }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > MAX_BYTES) { process.stderr.write("trace:export: the export exceeds 5 MiB\n"); return 1; }
    const trace = JSON.parse(bytes.toString("utf8")) as { schemaVersion?: unknown; runId?: unknown; eventCount?: unknown };
    if (trace.schemaVersion !== "fulfill402.trace.v1" || trace.runId !== runId) { process.stderr.write("trace:export: the API answered with an unexpected document\n"); return 1; }
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(`${target}.partial`, bytes, { mode: 0o600 });
    renameSync(`${target}.partial`, target);
    process.stdout.write(`Exported ${String(trace.eventCount)} events of run ${runId} to ${display(target)}\nValidate with: pnpm trace:validate -- ${display(target)} --run ${runId}\n`);
    return 0;
  } catch {
    process.stderr.write("trace:export: the API is not reachable or answered unexpectedly; start the lab with pnpm lab:up\n");
    return 1;
  } finally {
    if (cookie) await fetch(`${origin}/api/session`, { method: "DELETE", headers: { ...headers, Cookie: cookie }, redirect: "error", signal: AbortSignal.timeout(10_000) }).catch(() => undefined);
  }
}

process.exitCode = await main();
