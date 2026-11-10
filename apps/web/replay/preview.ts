import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { startStaticServer } from "./serve.ts";

/**
 * pnpm replay:preview -- [--port N]: serves the built static replay on 127.0.0.1 under /fulfill402/.
 * Exit codes: 0 stopped with Ctrl+C, 1 no build (run pnpm replay:build first), 2 usage.
 */
const ROOT = fileURLToPath(new URL("../build/replay/", import.meta.url));

function usage(message: string): never {
  process.stderr.write(`replay:preview: ${message}\nusage: pnpm replay:preview -- [--port N]   (N an integer 1024-65535, default 4402)\n`);
  process.exit(2);
}

let port = 4402;
try {
  const { values } = parseArgs({ options: { port: { type: "string" } }, strict: true, allowPositionals: false });
  if (values.port !== undefined) {
    if (!/^\d{4,5}$/.test(values.port) || Number(values.port) < 1024 || Number(values.port) > 65535) usage("--port must be an integer from 1024 to 65535");
    port = Number(values.port);
  }
} catch {
  usage("unknown or malformed option");
}

if (!existsSync(join(ROOT, "index.html"))) {
  process.stderr.write("replay:preview: no build at apps/web/build/replay; run pnpm replay:build first\n");
  process.exit(1);
}

const server = await startStaticServer({ root: ROOT, port });
process.stdout.write(`Serving the static replay (read only) at ${server.url}\nPress Ctrl+C to stop.\n`);
process.once("SIGINT", () => {
  void server.close().then(() => process.exit(0), () => process.exit(1));
});
