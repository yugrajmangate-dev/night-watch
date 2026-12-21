import { spawn } from "node:child_process";

const MAX_OUTPUT = 5_000_000;

/** Passed on to child processes. Everything else, API keys included, stays out of the watched repo's reach. */
const ENV_ALLOW =
  /^(PATH|HOME|USER|LOGNAME|SHELL|TMPDIR|LANG|LC_\w+|TZ|SSL_CERT_FILE|SSL_CERT_DIR|NODE_EXTRA_CA_CERTS|(https?|all|no)_proxy)$/i;

export interface CommandResult {
  /** null when the process was killed. */
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface CommandOptions {
  cwd: string;
  timeoutMs?: number;
}

export type RunCommand = (file: string, args: readonly string[], opts: CommandOptions) => Promise<CommandResult>;

export function childEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const kept = Object.entries(env).filter(([name]) => ENV_ALLOW.test(name));
  return { ...Object.fromEntries(kept), CI: "1", GIT_TERMINAL_PROMPT: "0" };
}

/**
 * Run a program with a fixed argument list. No shell is involved. On timeout the whole process group is
 * killed, so test runners cannot leave children behind. Rejects only when the program cannot be started.
 */
export const runCommand: RunCommand = (file, args, { cwd, timeoutMs = 120_000 }) =>
  new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd, env: childEnv(), detached: true, stdio: ["ignore", "pipe", "pipe"] });
    const out = { stdout: "", stderr: "" };
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }, timeoutMs);
    for (const name of ["stdout", "stderr"] as const) {
      child[name].setEncoding("utf8");
      child[name].on("data", (chunk: string) => {
        // Keep the end: that is where test runners print their summary.
        out[name] = (out[name] + chunk).slice(-MAX_OUTPUT);
      });
    }
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, ...out, timedOut });
    });
  });

/** The last lines of a command's output, short enough for a report. */
export function tail(result: CommandResult, max = 1500): string {
  return `${result.stdout}\n${result.stderr}`.trim().slice(-max);
}
