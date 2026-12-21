import type { RunLogger } from "./logger.ts";
import { StepStore } from "./step-store.ts";
import { STAGES } from "./types.ts";
import type { Json, RepoConfig, StepHandlers } from "./types.ts";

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
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Run every {repo, stage} step once. Steps already marked done in the store are skipped, so a
 * restarted process continues where the last one stopped. A step left "running" by a crash, or
 * one that failed, is run again. If a stage fails, the later stages of that repo are skipped
 * for this pass; other repos carry on.
 */
export async function runPass(opts: PassOptions): Promise<PassSummary> {
  const { repos, handlers, store, logger, onStep } = opts;
  const stages = opts.stages ?? STAGES;
  const summary: PassSummary = { done: 0, skipped: 0, failed: 0 };

  for (const repoConfig of repos) {
    const previous: Record<string, Json | undefined> = {};
    let blockedBy: string | undefined;

    for (const stage of stages) {
      const step = { repo: repoConfig.name, stage };
      const existing = store.get(step);

      if (existing?.status === "done") {
        previous[stage] = existing.result;
        summary.skipped++;
        logger.stepSkip(step.repo, stage, "already done");
        continue;
      }
      if (blockedBy) {
        summary.skipped++;
        logger.stepSkip(step.repo, stage, `earlier stage ${blockedBy} failed`);
        continue;
      }
      const handler = handlers[stage];
      if (!handler) {
        summary.skipped++;
        logger.stepSkip(step.repo, stage, "no handler");
        continue;
      }

      const attempt = store.markStarted(step);
      logger.stepStart(step.repo, stage, attempt);
      onStep?.(step.repo, stage);
      const t0 = Date.now();
      try {
        const result = await handler({ ...step, repoConfig, previous: { ...previous } });
        store.markDone(step, result ?? null);
        previous[stage] = result;
        summary.done++;
        logger.stepFinish(step.repo, stage, Date.now() - t0);
      } catch (err) {
        store.markFailed(step, message(err));
        logger.stepError(step.repo, stage, message(err));
        summary.failed++;
        blockedBy = stage;
      }
    }
  }
  return summary;
}
