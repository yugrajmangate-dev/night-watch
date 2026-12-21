import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ModelProvider } from "@future-agi/omega-core";
import { runFixer } from "./fixer.ts";
import type { FixReport } from "./fixer.ts";
import type { RunLogger } from "./logger.ts";
import { ModelBudget, createNightModel, modelSettings } from "./model.ts";
import { writeMorningReport, writeNote } from "./reporter.ts";
import type { ReportSource } from "./reporter.ts";
import { runScout } from "./scout.ts";
import type { ScoutOptions, ScoutReport } from "./scout.ts";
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

export interface NightOptions extends StageOptions {
  /** What the morning report covers. `allowPush` also decides whether the Fixer may open pull requests. */
  report: ReportSource;
}

/** The night's model for one repo, with the shared budget and logged retries. */
function nightModel(opts: StageOptions): { budget: ModelBudget; provider: (repo: string) => ModelProvider } {
  const { model, maxCalls } = modelSettings();
  const budget = new ModelBudget(opts.budgetFile, maxCalls);
  const provider = (repo: string) =>
    createNightModel(model, {
      budget,
      onRetry: (notice) => opts.logger.log({ event: "model_retry", repo, ...notice }),
    });
  return { budget, provider };
}

/** The Scout stage: inspect the repo, write runs/<date>/findings/<repo>.json, and pass the report on. */
export function scoutStage(opts: StageOptions): StepHandler {
  const { budget, provider: modelFor } = nightModel(opts);
  return async ({ repo, repoConfig }) => {
    const provider = modelFor(repo);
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

/** The Fixer stage: try the safe findings and write kept patches to runs/<date>/patches/<repo>/. */
export function fixerStage(opts: NightOptions): StepHandler {
  const { budget, provider } = nightModel(opts);
  return async ({ repo, repoConfig, previous }) => {
    if (!previous.scout) throw new Error("no Scout report to work from");
    const report = await runFixer({
      ...opts.io,
      repo: repoConfig,
      scout: previous.scout as unknown as ScoutReport,
      workspace: opts.workspace ?? "workspace",
      outDir: opts.outDir,
      date: opts.report.date,
      allowPush: opts.report.allowPush,
      provider: provider(repo),
      onFix: ({ id, status, detail }) => opts.logger.log({ event: "fix", repo, id, status, detail }),
    });
    opts.logger.log({
      event: "fixer_report",
      repo,
      kept: report.fixes.filter((fix) => fix.status === "kept").length,
      tried: report.fixes.filter((fix) => fix.status !== "left").length,
      blocked: report.blocked,
      agentError: report.agentError,
      pullRequest: report.pullRequest,
      modelCallsTonight: budget.used(),
    });
    return report as unknown as Json;
  };
}

/** The Reporter stage: write the note for this repo and bring the morning report up to date. */
export function reporterStage(opts: NightOptions): StepHandler {
  const { budget, provider } = nightModel(opts);
  return async ({ repo, previous }) => {
    const night = {
      repo,
      scout: previous.scout as unknown as ScoutReport | undefined,
      fixer: previous.fixer as unknown as FixReport | undefined,
      unfinished: [],
    };
    const { note, agentError } = await writeNote(night, provider(repo));
    opts.logger.log({ event: "reporter_note", repo, agentError, modelCallsTonight: budget.used() });
    await writeMorningReport(opts.report, false, { ...night, note, noteError: agentError });
    return { note, agentError };
  };
}

export function nightHandlers(opts: NightOptions): StepHandlers {
  return { scout: scoutStage(opts), fixer: fixerStage(opts), reporter: reporterStage(opts) };
}
