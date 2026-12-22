import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Json, LogEntry } from "./types.ts";

/** Local calendar date, YYYY-MM-DD. */
export function localDate(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function runDir(runsRoot: string, date: string): string {
  return join(runsRoot, date);
}

/**
 * Append-only JSON Lines log. Each line carries an ISO timestamp. Lines are appended
 * synchronously so a hard kill loses at most the line being written.
 */
export class RunLogger {
  readonly path: string;
  private readonly now: () => Date;
  private readonly fields: Record<string, Json>;

  constructor(path: string, now: () => Date = () => new Date(), fields: Record<string, Json> = {}) {
    this.path = path;
    this.now = now;
    this.fields = fields;
    mkdirSync(dirname(path), { recursive: true });
  }

  /** A logger for the same file that adds `fields` to every line, such as the pass number. */
  with(fields: Record<string, Json>): RunLogger {
    return new RunLogger(this.path, this.now, { ...this.fields, ...fields });
  }

  log(entry: LogEntry): void {
    const line = JSON.stringify({ ts: this.now().toISOString(), ...this.fields, ...entry });
    appendFileSync(this.path, `${line}\n`);
  }

  stepStart(repo: string, stage: string, attempt: number): void {
    this.log({ event: "step_start", repo, stage, attempt });
  }

  stepFinish(repo: string, stage: string, durationMs: number): void {
    this.log({ event: "step_finish", repo, stage, durationMs });
  }

  stepSkip(repo: string, stage: string, reason: string): void {
    this.log({ event: "step_skip", repo, stage, reason });
  }

  stepError(repo: string, stage: string, error: string): void {
    this.log({ event: "step_error", repo, stage, error });
  }
}

/**
 * Write a heartbeat line every `intervalMs` (default one minute) until the returned function is called.
 * The timer is unref'd so it never keeps the process alive on its own.
 */
export function startHeartbeat(
  logger: RunLogger,
  extra: () => Record<string, string | number | boolean | null> = () => ({}),
  intervalMs = 60_000,
): () => void {
  const beat = () => logger.log({ event: "heartbeat", pid: process.pid, ...extra() });
  const timer = setInterval(beat, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
