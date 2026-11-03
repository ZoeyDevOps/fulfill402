import { spawn } from "node:child_process";

export interface RunResult {
  /** Exit status; null when the program could not be started or was killed. */
  code: number | null;
  stdout: string;
  stderr: string;
  /** "not_found" when the executable does not exist. */
  failure?: "not_found" | "spawn_failed" | "timeout";
}

export interface RunOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /** Stream output to this terminal instead of capturing it. */
  inherit?: boolean;
  timeoutMs?: number;
}

export type Runner = (command: string, args: readonly string[], options?: RunOptions) => Promise<RunResult>;

/**
 * Runs a fixed program with a fixed argument vector. There is never a shell, so arguments are
 * passed verbatim on every platform and nothing is interpolated.
 */
export const runFixed: Runner = (command, args, options = {}) =>
  new Promise(resolve => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (result: RunResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const child = spawn(command, [...args], {
      cwd: options.cwd,
      env: options.env ?? process.env,
      shell: false,
      windowsHide: true,
      stdio: options.inherit ? ["ignore", "inherit", "inherit"] : ["ignore", "pipe", "pipe"],
    });
    const timer = options.timeoutMs
      ? setTimeout(() => {
          child.kill();
          finish({ code: null, stdout, stderr, failure: "timeout" });
        }, options.timeoutMs)
      : undefined;
    child.stdout?.on("data", chunk => (stdout += chunk));
    child.stderr?.on("data", chunk => (stderr += chunk));
    child.on("error", error => {
      finish({ code: null, stdout, stderr, failure: (error as NodeJS.ErrnoException).code === "ENOENT" ? "not_found" : "spawn_failed" });
    });
    child.on("close", code => finish({ code, stdout, stderr }));
  });
