import { FileDurableRunStore } from "@future-agi/omega-core";
import type { DurableRunRecord } from "@future-agi/omega-core";
import { ensureOmegaHome } from "./omega-home.ts";
import type { Json, StepId, StepRecord, StepStatus } from "./types.ts";

export function stepKey(step: StepId): string {
  return `${step.repo}:${step.stage}`;
}

/** The step a durable run stands for, or undefined for a run that is not a step. */
export function stepOf(metadata: unknown): StepId | undefined {
  const { repo, stage } = (metadata ?? {}) as Record<string, unknown>;
  return typeof repo === "string" && typeof stage === "string" ? { repo, stage } : undefined;
}

function toStatus(run: DurableRunRecord): StepStatus {
  if (run.status === "succeeded") return "done";
  if (run.status === "failed" || run.status === "cancelled") return "failed";
  return run.status === "running" ? "running" : "queued";
}

/** A crash leaves one run that Omega re-queues with a checkpoint, so each "queued" checkpoint is one more try. */
function tries(run: DurableRunRecord): number {
  return 1 + run.checkpoints.filter((c) => c.status === "queued").length;
}

function toRecord(step: StepId, runs: DurableRunRecord[]): StepRecord {
  const latest = runs[runs.length - 1] as DurableRunRecord;
  const status = toStatus(latest);
  return {
    ...step,
    status,
    attempts: runs.reduce((sum, run) => sum + tries(run), 0),
    startedAt: latest.startedAt ?? latest.createdAt,
    finishedAt: latest.endedAt,
    result: status === "done" ? (JSON.parse(latest.output?.content as string) as Json) : undefined,
    error: status === "failed" ? latest.error : undefined,
  };
}

/**
 * The step ledger: a {repo, stage} view over Omega's FileDurableRunStore. Each try at a step is a durable
 * run whose metadata names the step. Writes go through Omega's DurableRunController (see runner.ts); this
 * class only reads, so there is one source of truth on disk.
 */
export class StepStore {
  readonly runs: FileDurableRunStore;

  constructor(path: string) {
    ensureOmegaHome();
    this.runs = new FileDurableRunStore(path);
  }

  /** The latest state of every step, in the order the steps were first started. */
  async list(): Promise<StepRecord[]> {
    const byStep = new Map<string, { step: StepId; runs: DurableRunRecord[] }>();
    for (const run of await this.runs.list()) {
      const step = stepOf(run.metadata);
      if (!step) continue;
      const entry = byStep.get(stepKey(step)) ?? { step, runs: [] };
      entry.runs.push(run);
      byStep.set(stepKey(step), entry);
    }
    return [...byStep.values()].map((entry) => toRecord(entry.step, entry.runs));
  }

  async get(step: StepId): Promise<StepRecord | undefined> {
    return (await this.list()).find((record) => stepKey(record) === stepKey(step));
  }

  async isDone(step: StepId): Promise<boolean> {
    return (await this.get(step))?.status === "done";
  }
}
