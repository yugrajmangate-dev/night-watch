// The night loop: a pass over every repo every PASS_EVERY_MIN minutes until NIGHT_END. Each pass has its own
// step ledger, so a later pass checks everything again; a restart picks up the pass that was cut short.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { omegaDurableTaskScheduleDueState } from "@future-agi/omega-core";
import { message } from "./errors.ts";
import { localDate } from "./logger.ts";
import type { RunLogger } from "./logger.ts";
import type { PassSummary } from "./runner.ts";

export const DEFAULT_NIGHT_END = "06:00";
export const DEFAULT_PASS_EVERY_MIN = 30;
const CLOCK = /^([01]?\d|2[0-3]):([0-5]\d)$/;

export interface NightSettings {
  /** Local time the night ends, HH:MM. */
  end: string;
  /** Minutes from the start of one pass to the start of the next. */
  everyMin: number;
}

export function nightSettings(env: NodeJS.ProcessEnv = process.env): NightSettings {
  const end = env.NIGHT_END?.trim() || DEFAULT_NIGHT_END;
  if (!CLOCK.test(end)) throw new Error(`NIGHT_END must be a local time such as 06:00, not "${end}"`);
  const raw = env.PASS_EVERY_MIN?.trim() || String(DEFAULT_PASS_EVERY_MIN);
  const everyMin = Number(raw);
  if (!Number.isFinite(everyMin) || everyMin <= 0) throw new Error(`PASS_EVERY_MIN must be a positive number, not "${raw}"`);
  return { end, everyMin };
}

/** The first moment after `now` at which the local clock shows `hhmm`. */
export function nextClock(now: Date, hhmm: string): Date {
  const [, hours, minutes] = CLOCK.exec(hhmm) ?? [];
  if (hours === undefined || minutes === undefined) throw new Error(`not a local time: ${hhmm}`);
  const at = new Date(now);
  at.setHours(Number(hours), Number(minutes), 0, 0);
  if (at <= now) at.setDate(at.getDate() + 1);
  return at;
}

export interface PassRecord {
  n: number;
  startedAt: string;
  finishedAt?: string;
  summary?: PassSummary;
  error?: string;
}

/** What survives a restart: when the night ends, how often a pass starts, and the passes so far. */
export interface NightState {
  date: string;
  startedAt: string;
  end: string;
  everyMs: number;
  passes: PassRecord[];
}

/** A pass id names the night and the pass: 2026-12-22#3. */
export function passId(date: string, n: number): string {
  return `${date}#${n}`;
}

function writeAtomic(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.tmp`, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(`${path}.tmp`, path);
}

/** The night's files below the state folder: state/<date>/night.json and one ledger per pass. */
export class NightFile {
  readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  ledgerPath(date: string, n: number): string {
    return join(this.root, date, `pass-${n}`, "durable-runs.json");
  }

  load(date: string): NightState | undefined {
    const path = join(this.root, date, "night.json");
    return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as NightState) : undefined;
  }

  /** The date of the night last opened, which a restart resumes while that night lasts. */
  current(): string | undefined {
    const path = join(this.root, "current-night.json");
    return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as { date: string }).date : undefined;
  }

  save(state: NightState): void {
    writeAtomic(join(this.root, state.date, "night.json"), state);
    writeAtomic(join(this.root, "current-night.json"), { date: state.date });
  }
}

/** A night still has work while it has not ended or a pass is unfinished. */
function inProgress(state: NightState | undefined, now: Date): boolean {
  if (!state) return false;
  const last = state.passes.at(-1);
  return now.getTime() < Date.parse(state.end) || (last !== undefined && last.finishedAt === undefined);
}

export interface OpenNightOptions {
  end: Date;
  everyMs: number;
  /** A fixed night date, such as NIGHT_DATE. Otherwise the night in progress, or today. */
  date?: string;
}

/** Resume the night in progress, or start a new one. A resumed night keeps its own end and interval. */
export function openNight(file: NightFile, now: Date, opts: OpenNightOptions): NightState {
  const pointed = file.current();
  const date = opts.date ?? (pointed && inProgress(file.load(pointed), now) ? pointed : localDate(now));
  const known = file.load(date);
  if (known) return known;
  const state: NightState = { date, startedAt: now.toISOString(), end: opts.end.toISOString(), everyMs: opts.everyMs, passes: [] };
  file.save(state);
  return state;
}

export type NextStep = { kind: "run"; n: number; resumed: boolean } | { kind: "wait"; until: Date } | { kind: "end" };

/**
 * What the loop does next. An unfinished pass is always resumed first, even after the end. Otherwise Omega's
 * interval schedule says when the next pass is due: one interval after the last pass started. A pass that
 * ran long makes the next one start at once, and no pass starts that was not due before the end.
 */
export function nextStep(state: NightState, now: Date): NextStep {
  const last = state.passes.at(-1);
  if (last && last.finishedAt === undefined) return { kind: "run", n: last.n, resumed: true };
  const schedule = {
    scheduleId: `night-${state.date}`,
    taskId: "night-watch-pass",
    cadence: "interval" as const,
    intervalMs: state.everyMs,
    lastRunAt: last?.startedAt,
  };
  const due = omegaDurableTaskScheduleDueState(schedule, now.toISOString());
  const nextAt = due.nextRunAt ? Date.parse(due.nextRunAt) : now.getTime();
  if (nextAt >= Date.parse(state.end)) return { kind: "end" };
  if (due.due) return { kind: "run", n: (last?.n ?? 0) + 1, resumed: false };
  return { kind: "wait", until: new Date(nextAt) };
}

export interface NightLoopOptions {
  file: NightFile;
  state: NightState;
  logger: RunLogger;
  /** Run pass `n` over every repo with that pass's own ledger. */
  runOnePass: (n: number, resumed: boolean) => Promise<PassSummary>;
  /** Called after each pass, for the morning report. */
  afterPass?: (state: NightState) => Promise<void>;
  /** Called before the loop sleeps until the next pass. */
  onWait?: (until: Date) => void;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
}

async function runPassOfNight(opts: NightLoopOptions, n: number, resumed: boolean, now: () => Date): Promise<void> {
  const { state, file, logger } = opts;
  if (!resumed) {
    state.passes.push({ n, startedAt: now().toISOString() });
    file.save(state);
  }
  const record = state.passes.at(-1) as PassRecord;
  logger.log({ event: "pass_start", pass: n, passId: passId(state.date, n), resumed });
  try {
    record.summary = await opts.runOnePass(n, resumed);
    logger.log({ event: "pass_finish", pass: n, ...record.summary });
  } catch (err) {
    // A broken pass must not end the night: the next pass tries again with a fresh ledger.
    record.error = message(err);
    logger.log({ event: "pass_error", pass: n, error: record.error });
  }
  record.finishedAt = now().toISOString();
  file.save(state);
  try {
    await opts.afterPass?.(state);
  } catch (err) {
    logger.log({ event: "report_error", pass: n, error: message(err) });
  }
}

/** Run passes until the night ends. Returns the night's state. */
export async function runNight(opts: NightLoopOptions): Promise<NightState> {
  const now = opts.now ?? (() => new Date());
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((wake) => setTimeout(wake, ms)));
  for (;;) {
    const next = nextStep(opts.state, now());
    if (next.kind === "end") break;
    if (next.kind === "run") {
      await runPassOfNight(opts, next.n, next.resumed, now);
      continue;
    }
    opts.logger.log({ event: "pass_wait", until: next.until.toISOString(), nextPass: opts.state.passes.length + 1 });
    opts.onWait?.(next.until);
    await sleep(Math.max(0, next.until.getTime() - now().getTime()));
  }
  opts.logger.log({ event: "night_end", passes: opts.state.passes.length, end: opts.state.end });
  return opts.state;
}
