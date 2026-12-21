import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RunLogger } from "./logger.ts";
import { ModelBudget, createNightModel, modelSettings } from "./model.ts";
import { runScout } from "./scout.ts";
import type { ScoutOptions } from "./scout.ts";
import type { Json, StepHandler, StepHandlers } from "./types.ts";

export interface StageOptions {
  logger: RunLogger;
  /** Where the night's reports go: runs/<date>. */
  outDir: string;
  /** Holds the night's model call count, shared by every process of that night. */
  budgetFile: string;
  workspace?: string;
  /** Stand-ins for the command runner and fetch, for tests. */
  io?: Pick<ScoutOptions, "run" | "fetchFn">;
}

/** The Scout stage: inspect the repo, write runs/<date>/findings/<repo>.json, and pass the report on. */
export function scoutStage(opts: StageOptions): StepHandler {
  const { model, maxCalls } = modelSettings();
  const budget = new ModelBudget(opts.budgetFile, maxCalls);
  return async ({ repo, repoConfig }) => {
    const provider = createNightModel(model, {
      budget,
      onRetry: (notice) => opts.logger.log({ event: "model_retry", repo, ...notice }),
    });
    const report = await runScout({ ...opts.io, repo: repoConfig, workspace: opts.workspace ?? "workspace", provider });
    const dir = join(opts.outDir, "findings");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${repo}.json`), `${JSON.stringify(report, null, 2)}\n`);
    opts.logger.log({
      event: "scout_report",
      repo,
      findings: report.findings.length,
      agentError: report.agentError,
      modelCallsTonight: budget.used(),
      modelCallLimit: budget.max,
    });
    return report as unknown as Json;
  };
}

/** Scout is real. Fixer and Reporter are placeholders until their agents are added. */
export function nightHandlers(opts: StageOptions): StepHandlers {
  return {
    scout: scoutStage(opts),
    fixer: (ctx) => ({ stage: "fixer", repo: ctx.repo, patches: [], implemented: false }),
    reporter: (ctx) => ({ stage: "reporter", repo: ctx.repo, implemented: false }),
  };
}
