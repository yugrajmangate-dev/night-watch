import { DurableRunController, DurableRunWorker, OmegaRuntime, agent } from "@future-agi/omega-core";
import type { AgentSpec, RunInput, RunOutput } from "@future-agi/omega-core";
import { stepKey, stepOf } from "./step-store.ts";
import type { StepStore } from "./step-store.ts";
import type { Json, StepId, StepRecord } from "./types.ts";

/** Longer than three missed heartbeats (Omega beats at a third of this), so a live worker is never robbed. */
export const DEFAULT_STALE_AFTER_MS = 15_000;

type StepExecutor = (step: StepId) => Promise<Json>;

/** The envelope for a step. The model work happens inside the step, in agents such as Scout. */
const stepAgent = agent({
  id: "night-watch-step",
  name: "Night Watch step",
  instructions: "Runs one {repo, stage} step in code.",
  memory: false,
  learning: false,
}).spec;

/** An OmegaRuntime whose run is one Night Watch step, so Omega's controller and worker can drive it. */
class StepRuntime extends OmegaRuntime {
  private readonly execute: StepExecutor;

  constructor(execute: StepExecutor) {
    super({});
    this.execute = execute;
  }

  override async run(spec: AgentSpec, input: RunInput): Promise<RunOutput> {
    const step = stepOf(input.metadata);
    if (!step) throw new Error("durable run does not name a repo and stage");
    const result = await this.execute(step);
    const id = `${stepKey(step)}:${Date.now()}`;
    return {
      id,
      agentId: spec.id,
      sessionId: input.sessionId ?? id,
      traceId: input.traceId ?? id,
      content: JSON.stringify(result ?? null),
      messages: [],
      toolResults: [],
      learningItems: [],
      memoriesWritten: [],
    };
  }
}

export interface StepWorkerOptions {
  store: StepStore;
  execute: StepExecutor;
  /** How old a dead worker's last heartbeat must be before its step is taken over. */
  staleAfterMs?: number;
}

/** Runs steps one at a time as Omega durable runs. */
export class StepWorker {
  private readonly store: StepStore;
  private readonly controller: DurableRunController;
  private readonly worker: DurableRunWorker;
  private readonly pollMs: number;

  constructor(opts: StepWorkerOptions) {
    const staleAfterMs = opts.staleAfterMs ?? DEFAULT_STALE_AFTER_MS;
    this.store = opts.store;
    this.pollMs = Math.min(500, Math.max(20, Math.floor(staleAfterMs / 4)));
    this.controller = new DurableRunController({
      runtime: new StepRuntime(opts.execute),
      store: opts.store.runs,
      // The run log is runs/<date>/log.jsonl; Omega's own trace events are not kept.
      trace: { record: async () => {} },
    });
    this.worker = new DurableRunWorker({
      controller: this.controller,
      workerId: `night-watch-${process.pid}`,
      recoverStaleAfterMs: staleAfterMs,
    });
  }

  /**
   * Run a step to its end and return its record. A step that a killed process left queued or running is
   * picked up again rather than submitted twice; a running one waits until its heartbeat has gone stale.
   */
  async run(step: StepId): Promise<StepRecord> {
    const metadata = { repo: step.repo, stage: step.stage };
    const isOpen = (r: { status: string; metadata?: unknown }) => {
      const other = stepOf(r.metadata);
      return other !== undefined && stepKey(other) === stepKey(step) && ["queued", "running"].includes(r.status);
    };
    await this.controller.submitIfAbsent(
      stepAgent,
      { input: stepKey(step), metadata },
      (records) => records.some(isOpen),
      { metadata },
    );
    for (;;) {
      const dispatched = await this.worker.runOnce();
      const record = await this.store.get(step);
      if (record?.status === "done" || record?.status === "failed") return record;
      if (!dispatched) await new Promise((wake) => setTimeout(wake, this.pollMs));
    }
  }
}
