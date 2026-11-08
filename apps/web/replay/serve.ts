import { createReadStream, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, resolve, sep } from "node:path";

/**
 * A static file server for the built replay and nothing else: GET and HEAD under one base path, files
 * under one root, no directory listing, no proxy, no API. Used by replay:preview and the static-only proof.
 */
export interface ServedRequest {
  method: string;
  path: string;
  status: number;
}

export interface StaticServer {
  origin: string;
  url: string;
  requests: ServedRequest[];
  close(): Promise<void>;
}

export interface StaticServerOptions {
  root: string;
  basePath?: string;
  port?: number;
}

const BASE_PATH = /^\/([A-Za-z0-9._-]+\/)*$/;
const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

/** The file a request names, or the status refusing it. Only the remainder after the base path is decoded, once. */
function locate(root: string, basePath: string, rawUrl: string): { file: string } | { status: number; location?: string } {
  const path = rawUrl.split("?", 1)[0]!;
  if (path === basePath.slice(0, -1) && basePath !== "/") return { status: 301, location: basePath };
  if (!path.startsWith(basePath)) return { status: 404 };
  let rest: string;
  try {
    rest = decodeURIComponent(path.slice(basePath.length));
  } catch {
    return { status: 400 };
  }
  if (rest.includes("..") || rest.includes("\\") || rest.includes("\0") || rest.includes("//")) return { status: 404 };
  const file = resolve(root, rest === "" ? "index.html" : rest);
  if (!file.startsWith(root + sep)) return { status: 404 };
  try {
    if (!statSync(file).isFile()) return { status: 404 };
  } catch {
    return { status: 404 };
  }
  return { file };
}

export async function startStaticServer(options: StaticServerOptions): Promise<StaticServer> {
  const basePath = options.basePath ?? "/fulfill402/";
  if (!BASE_PATH.test(basePath)) throw new Error("startStaticServer: basePath must be / or /segment/.../");
  const root = resolve(options.root);
  const requests: ServedRequest[] = [];
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const method = request.method ?? "";
    const url = request.url ?? "";
    const finish = (status: number, headers: Record<string, string> = {}) => {
      requests.push({ method, path: url, status });
      response.writeHead(status, { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers });
    };
    if (method !== "GET" && method !== "HEAD") {
      finish(405, { Allow: "GET, HEAD" });
      response.end();
      return;
    }
    const target = locate(root, basePath, url);
    if (!("file" in target)) {
      finish(target.status, target.location ? { Location: target.location } : {});
      response.end();
      return;
    }
    finish(200, { "Content-Type": CONTENT_TYPES[extname(target.file).toLowerCase()] ?? "application/octet-stream" });
    if (method === "HEAD") {
      response.end();
      return;
    }
    createReadStream(target.file).on("error", () => response.destroy()).pipe(response);
  });
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(options.port ?? 0, "127.0.0.1", () => done());
  });
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return {
    origin,
    url: origin + basePath,
    requests,
    close: () => new Promise<void>((done, fail) => {
      server.closeAllConnections();
      server.close(error => (error ? fail(error) : done()));
    }),
  };
}
