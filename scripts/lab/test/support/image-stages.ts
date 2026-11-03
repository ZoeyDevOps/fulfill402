import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, posix } from "node:path";

/**
 * Rehearses the Dockerfile's stages outside Docker: each stage becomes a directory holding what
 * the stage would hold (its parent stage, its COPY sources from the build context after
 * .dockerignore, its COPY --from sources), and its pnpm RUN commands run there. This catches a file
 * a stage forgets to copy. It is not a Docker build: base image contents, users, permissions and
 * BuildKit itself are not modeled, and unsupported syntax fails loudly instead of being guessed.
 */
export interface CopyStep {
  kind: "copy";
  from: string | undefined;
  sources: string[];
  dest: string;
  line: number;
}

export interface RunStep {
  kind: "run";
  command: string;
  line: number;
}

export interface Stage {
  name: string;
  base: string;
  workdir: string;
  steps: (CopyStep | RunStep)[];
}

const IGNORED_INSTRUCTIONS = new Set(["ENV", "USER", "CMD", "LABEL", "EXPOSE", "ENTRYPOINT"]);

export function parseDockerfile(text: string): Stage[] {
  const args = new Map<string, string>();
  const stages: Stage[] = [];
  const logical: { text: string; line: number }[] = [];
  let pending: { text: string; line: number } | undefined;
  text.split("\n").forEach((raw, index) => {
    const line = raw.trim();
    if (!pending && (line === "" || line.startsWith("#"))) return;
    const current = pending ?? { text: "", line: index + 1 };
    current.text += line.endsWith("\\") ? `${line.slice(0, -1)} ` : line;
    pending = line.endsWith("\\") ? current : undefined;
    if (!pending) logical.push(current);
  });
  const expand = (value: string) => value.replace(/\$\{([A-Z_]+)\}/g, (_, name: string) => args.get(name) ?? "");
  for (const { text: instruction, line } of logical) {
    const [keyword = "", ...rest] = instruction.split(/\s+/);
    const body = instruction.slice(keyword.length).trim();
    const stage = stages.at(-1);
    switch (keyword.toUpperCase()) {
      case "ARG": {
        const [name, value = ""] = body.split("=", 2);
        if (!stage) args.set(name!, value);
        break;
      }
      case "FROM": {
        const match = /^(\S+)(?:\s+AS\s+(\S+))?$/i.exec(body);
        if (!match) throw new Error(`Dockerfile:${line}: unsupported FROM`);
        const base = expand(match[1]!);
        // A stage built FROM another stage inherits its working directory.
        const parent = stages.find(candidate => candidate.name === base.toLowerCase());
        stages.push({ name: (match[2] ?? `stage${stages.length}`).toLowerCase(), base: base.toLowerCase(), workdir: parent?.workdir ?? "/", steps: [] });
        break;
      }
      case "WORKDIR":
        stage!.workdir = posix.resolve(stage!.workdir, body);
        break;
      case "COPY": {
        if (body.startsWith("[")) throw new Error(`Dockerfile:${line}: JSON-form COPY is not modeled`);
        let from: string | undefined;
        const paths = rest.filter(token => {
          if (token.startsWith("--from=")) from = token.slice("--from=".length).toLowerCase();
          else if (token.startsWith("--chown=") || token.startsWith("--chmod=")) return false;
          else if (token.startsWith("--")) throw new Error(`Dockerfile:${line}: unsupported COPY flag`);
          return !token.startsWith("--");
        });
        if (paths.length < 2) throw new Error(`Dockerfile:${line}: COPY needs a source and a destination`);
        stage!.steps.push({ kind: "copy", from, sources: paths.slice(0, -1), dest: paths.at(-1)!, line });
        break;
      }
      case "RUN":
        if (body.startsWith("[")) throw new Error(`Dockerfile:${line}: JSON-form RUN is not modeled`);
        stage!.steps.push({ kind: "run", command: body, line });
        break;
      default:
        if (!IGNORED_INSTRUCTIONS.has(keyword.toUpperCase())) throw new Error(`Dockerfile:${line}: ${keyword} is not modeled`);
    }
  }
  return stages;
}

/** .dockerignore matching as Docker does it: a pattern excludes a path or any of its parents. */
export function dockerignoreMatcher(text: string): (path: string) => boolean {
  const patterns = text
    .split("\n")
    .map(line => line.trim())
    .filter(line => line !== "" && !line.startsWith("#"))
    .map(line => {
      if (line.startsWith("!")) throw new Error(".dockerignore exceptions are not modeled");
      const pattern = posix.normalize(line).replace(/^\/+/, "").replace(/\/+$/, "");
      let source = "";
      for (let i = 0; i < pattern.length; i += 1) {
        const char = pattern[i]!;
        if (char === "*" && pattern[i + 1] === "*") {
          source += pattern[i + 2] === "/" ? "(?:.*/)?" : ".*";
          i += pattern[i + 2] === "/" ? 2 : 1;
        } else if (char === "*") source += "[^/]*";
        else if (char === "?") source += "[^/]";
        else source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
      }
      return new RegExp(`^${source}$`);
    });
  return path => {
    const segments = path.split("/");
    return segments.some((_, index) => {
      const candidate = segments.slice(0, index + 1).join("/");
      return patterns.some(pattern => pattern.test(candidate));
    });
  };
}

/**
 * The build context of a clean checkout: files Git would check out (tracked or untracked, not
 * ignored) minus .dockerignore. A real build from a working directory also sends files Git ignores,
 * so .dockerignore must exclude those itself (the test checks the secret-shaped ones).
 */
export function buildContext(root: string): Set<string> {
  const listed = spawnSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" });
  if (listed.status !== 0) throw new Error("the image rehearsal needs a Git checkout");
  const ignored = dockerignoreMatcher(readFileSync(join(root, ".dockerignore"), "utf8"));
  return new Set(listed.stdout.split("\0").filter(path => path !== "" && existsSync(join(root, path)) && !ignored(path)));
}

/** RUN commands that are not package-manager steps: modeled as no-ops, listed so new ones fail. */
export const NON_PNPM_RUN_COMMANDS = [
  "corepack enable pnpm",
  "mkdir -p /var/lib/fulfill402/buyer && chown node:node /var/lib/fulfill402/buyer && chmod 700 /var/lib/fulfill402/buyer",
];

function tokens(command: string): string[] {
  if (/[;&|<>`$()]/.test(command.replace(/"[^"]*"/g, ""))) throw new Error(`RUN ${command}: shell syntax is not modeled`);
  return [...command.matchAll(/"([^"]*)"|(\S+)/g)].map(match => match[1] ?? match[2]!);
}

function runPnpm(args: string[], cwd: string): Promise<{ code: number | null; output: string }> {
  // The pnpm running this test: a JavaScript entry runs under this Node, a standalone binary directly.
  const execPath = process.env["npm_execpath"];
  const [command, argv] =
    execPath && /pnpm/i.test(execPath)
      ? /\.[cm]?js$/.test(execPath)
        ? [process.execPath, [execPath, ...args]]
        : [execPath, args]
      : ["pnpm", args];
  return new Promise(resolve => {
    // Without Rust backtraces the bundler's own error stays within the output tail that is reported.
    const child = spawn(command, argv, { cwd, shell: false, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, CI: "1", RUST_BACKTRACE: "0" } });
    let output = "";
    child.stdout.on("data", chunk => (output += chunk));
    child.stderr.on("data", chunk => (output += chunk));
    child.on("close", code => resolve({ code, output }));
  });
}

export interface RehearsedStage {
  name: string;
  dir: string;
}

/**
 * Materializes the named stages in order under `workspace`. A failing RUN throws with the tail of
 * its output, so a missing input reads like the real build failure.
 */
export async function rehearseStages(root: string, workspace: string, stages: Stage[], names: string[]): Promise<Map<string, RehearsedStage>> {
  const context = buildContext(root);
  const done = new Map<string, RehearsedStage>();
  const byName = new Map(stages.map(stage => [stage.name, stage]));
  const materialize = async (name: string): Promise<RehearsedStage> => {
    const existing = done.get(name);
    if (existing) return existing;
    const stage = byName.get(name);
    if (!stage) throw new Error(`no stage ${name}`);
    if (stage.workdir !== "/app") throw new Error(`stage ${name}: only WORKDIR /app is modeled`);
    const dir = join(workspace, name);
    mkdirSync(dir, { recursive: true });
    if (byName.has(stage.base)) cpSync((await materialize(stage.base)).dir, dir, { recursive: true, verbatimSymlinks: true });
    const inApp = (path: string) => (path.startsWith("/") ? posix.relative("/app", path) : posix.normalize(path)).replace(/\/$/, "");
    for (const step of stage.steps) {
      if (step.kind === "run") {
        if (NON_PNPM_RUN_COMMANDS.includes(step.command)) continue;
        const argv = tokens(step.command);
        if (argv[0] !== "pnpm") throw new Error(`Dockerfile:${step.line}: RUN ${step.command} is not modeled`);
        const result = await runPnpm(argv.slice(1), dir);
        if (result.code !== 0) throw new Error(`stage ${name}, Dockerfile:${step.line} failed:\n${result.output.split("\n").slice(-40).join("\n")}`);
        continue;
      }
      const into = inApp(step.dest);
      const directoryDest = step.dest.endsWith("/") || step.sources.length > 1;
      for (const source of step.sources) {
        if (step.from) {
          const fromDir = (await materialize(step.from)).dir;
          const sourcePath = join(fromDir, inApp(source));
          if (!existsSync(sourcePath)) throw new Error(`Dockerfile:${step.line}: ${source} does not exist in stage ${step.from}`);
          const target = statSync(sourcePath).isDirectory() || !directoryDest ? join(dir, into) : join(dir, into, posix.basename(source));
          cpSync(sourcePath, target, { recursive: true, verbatimSymlinks: true });
          continue;
        }
        const relative = posix.normalize(source).replace(/\/$/, "");
        const files = context.has(relative) ? [relative] : [...context].filter(path => path.startsWith(`${relative}/`));
        if (files.length === 0) throw new Error(`Dockerfile:${step.line}: ${source} is not in the build context`);
        for (const file of files) {
          const target = context.has(relative)
            ? directoryDest || into === "" || into === "."
              ? join(dir, into, posix.basename(file))
              : join(dir, into)
            : join(dir, into, posix.relative(relative, file));
          mkdirSync(dirname(target), { recursive: true });
          cpSync(join(root, file), target);
        }
      }
    }
    const rehearsed = { name, dir };
    done.set(name, rehearsed);
    return rehearsed;
  };
  for (const name of names) await materialize(name);
  return done;
}

/** Node commands from compose.yaml's command, entrypoint and healthcheck lines (JSON flow sequences). */
export function composeNodeCommands(composeText: string): string[][] {
  return composeText
    .split("\n")
    .map(line => /^\s*(?:command|entrypoint|test):\s*(\[.*\])\s*$/.exec(line)?.[1])
    .filter((value): value is string => value !== undefined)
    .map(value => (JSON.parse(value) as string[]).filter(token => token !== "CMD"))
    .filter(argv => argv[0] === "node");
}
