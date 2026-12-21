import { mkdirSync, readFileSync, renameSync, writeFileSync, openSync, fsyncSync, closeSync } from "node:fs";
import { dirname } from "node:path";
import type { Json, StepId, StepRecord } from "./types.ts";

interface StoreFile {
  version: 1;
  steps: Record<string, StepRecord>;
}

export function stepKey(step: StepId): string {
  return `${step.repo}:${step.stage}`;
}

/**
 * Durable step ledger. Every change is written to disk (temp file, fsync, rename) before the
 * call returns, so a killed process never leaves a half-written file and a restart sees every
 * step that was recorded.
 */
export class StepStore {
  readonly path: string;
  private readonly now: () => Date;
  private data: StoreFile;

  constructor(path: string, now: () => Date = () => new Date()) {
    this.path = path;
    this.now = now;
    this.data = this.load();
  }

  private load(): StoreFile {
    let raw: string;
    try {
      raw = readFileSync(this.path, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, steps: {} };
      throw err;
    }
    const parsed = JSON.parse(raw) as StoreFile;
    if (parsed?.version !== 1 || typeof parsed.steps !== "object" || parsed.steps === null) {
      throw new Error(`step store ${this.path} has an unsupported format`);
    }
    return parsed;
  }

  private save(): void {
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    const fd = openSync(tmp, "r");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, this.path);
  }

  get(step: StepId): StepRecord | undefined {
    return this.data.steps[stepKey(step)];
  }

  isDone(step: StepId): boolean {
    return this.get(step)?.status === "done";
  }

  list(): StepRecord[] {
    return Object.values(this.data.steps);
  }

  /** Record that a step began. Returns the attempt number (1 for a first try). */
  markStarted(step: StepId): number {
    const attempts = (this.get(step)?.attempts ?? 0) + 1;
    this.data.steps[stepKey(step)] = {
      repo: step.repo,
      stage: step.stage,
      status: "running",
      attempts,
      startedAt: this.now().toISOString(),
    };
    this.save();
    return attempts;
  }

  markDone(step: StepId, result: Json): void {
    const current = this.requireRecord(step);
    this.data.steps[stepKey(step)] = {
      ...current,
      status: "done",
      finishedAt: this.now().toISOString(),
      result,
      error: undefined,
    };
    this.save();
  }

  markFailed(step: StepId, error: string): void {
    const current = this.requireRecord(step);
    this.data.steps[stepKey(step)] = {
      ...current,
      status: "failed",
      finishedAt: this.now().toISOString(),
      error,
    };
    this.save();
  }

  private requireRecord(step: StepId): StepRecord {
    const record = this.get(step);
    if (!record) throw new Error(`step ${stepKey(step)} was never started`);
    return record;
  }
}
