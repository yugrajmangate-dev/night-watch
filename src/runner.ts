import { crewCause, nightCrew } from "./crew.ts";
import type { RunLogger } from "./logger.ts";
import type { StepStore } from "./step-store.ts";
import { StepWorker } from "./step-worker.ts";
import { STAGES } from "./types.ts";
import type { Json, RepoConfig, StepHandlers, StepId } from "./types.ts";

export interface PassSummary {
  done: number;
  skipped: number;
  failed: number;
}

export interface PassOptions {
  repos: RepoConfig[];
  handlers: StepHandlers;
  store: StepStore;
  logger: RunLogger;
  /** Stage order; defaults to scout, fixer, reporter. */
  stages?: readonly string[];
  /** Called when a step starts, so the heartbeat can report what is running. */
  onStep?: (repo: string, stage: string) => void;
  /** How old a dead worker's last heartbeat must be before its step is resumed. */
  staleAfterMs?: number;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Build the function that does the work of one step: find its handler, run it, log start and end. */
function stepExecutor(opts: PassOptions, stages: readonly string[]): (step: StepId) => Promise<Json> {
  const { repos, handlers, store, logger, onStep } = opts;

  async function earlierResults(step: StepId): Promise<Record<string, Json | undefined>> {
    const previous: Record<string, Json | undefined> = {};
    const earlier = stages.slice(0, Math.max(0, stages.indexOf(step.stage)));
    for (const record of await store.list()) {
      if (record.repo === step.repo && record.status === "done" && earlier.includes(record.stage)) {
        previous[record.stage] = record.result;
      }
    }
    return previous;
  }

  return async (step) => {
    const { repo, stage } = step;
    logger.stepStart(repo, stage, (await store.get(step))?.attempts ?? 1);
    onStep?.(repo, stage);
    const t0 = Date.now();
    try {
      const repoConfig = repos.find((r) => r.name === repo);
      const handler = handlers[stage];
      if (!repoConfig || !handler) throw new Error(`${repo}:${stage} is no longer in the watch list`);
      const result = await handler({ repo, stage, repoConfig, previous: await earlierResults(step) });
      logger.stepFinish(repo, stage, Date.now() - t0);
      return result ?? null;
    } catch (err) {
      logger.stepError(repo, stage, message(err));
      throw err;
    }
  };
}

/** Stops a repo's crew after a failed step. The step's own error is already logged. */
class StageFailed extends Error {}

/**
 * Send one Omega crew (Scout, Fixer, Reporter) to each repo. Every crew task is a {repo, stage} step that
 * runs as an Omega durable run. Steps already done in the store are skipped, so a restarted process
 * continues where the last one stopped. A step left running by a crash is recovered by Omega's worker, and
 * one that failed is submitted again. If a stage fails, the later stages of that repo are skipped for this
 * pass; other repos carry on.
 */
export async function runPass(opts: PassOptions): Promise<PassSummary> {
  const { repos, handlers, store, logger } = opts;
  const stages = opts.stages ?? STAGES;
  const worker = new StepWorker({ store, execute: stepExecutor(opts, stages), staleAfterMs: opts.staleAfterMs });
  const summary: PassSummary = { done: 0, skipped: 0, failed: 0 };

  function skip({ repo, stage }: StepId, reason: string): Json {
    summary.skipped++;
    logger.stepSkip(repo, stage, reason);
    return { repo, stage, status: "skipped", reason };
  }

  async function runStage(step: StepId): Promise<Json> {
    if (await store.isDone(step)) return skip(step, "already done");
    if (!handlers[step.stage]) return skip(step, "no handler");
    const record = await worker.run(step);
    if (record.status !== "done") {
      summary.failed++;
      throw new StageFailed(step.stage);
    }
    summary.done++;
    return { ...step, status: "done" };
  }

  for (const { name: repo } of repos) {
    try {
      await nightCrew(stages, (stage) => runStage({ repo, stage })).kickoff({ repo });
    } catch (err) {
      const cause = crewCause(err);
      if (!(cause instanceof StageFailed)) throw cause;
      const failed = cause.message;
      for (const stage of stages.slice(stages.indexOf(failed) + 1)) {
        const step = { repo, stage };
        skip(step, (await store.isDone(step)) ? "already done" : `earlier stage ${failed} failed`);
      }
    }
  }
  return summary;
}
