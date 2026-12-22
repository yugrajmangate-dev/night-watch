// Collects the facts of a night from the step ledger and the run log. No model is involved.
import { existsSync, readFileSync } from "node:fs";
import type { FixReport } from "./fixer.ts";
import type { ScoutReport } from "./scout.ts";
import type { LogEntry, StepRecord } from "./types.ts";

export interface RepoNight {
  repo: string;
  scout?: ScoutReport;
  fixer?: FixReport;
  note?: string;
  noteError?: string | null;
  /** Stages that did not finish. */
  unfinished: string[];
}

type TimedEntry = LogEntry & { ts: string };

/** One pass of the night: every repo as that pass's own ledger left it. */
export interface PassNight {
  n: number;
  startedAt?: string;
  finishedAt?: string;
  repos: RepoNight[];
}

export interface Night {
  date: string;
  /** False while the pass is still going, for a report written by the Reporter step itself. */
  finished: boolean;
  /** Each repo as its latest checked pass left it. */
  repos: RepoNight[];
  /** Every pass so far, oldest first. */
  passes?: PassNight[];
  log: TimedEntry[];
}

/** A repo as the newest pass that checked it left it, so an unfinished last pass does not blank the report. */
export function latestRepoNight(repo: string, passes: PassNight[]): RepoNight {
  const all = passes.map((p) => p.repos.find((r) => r.repo === repo)).filter((r): r is RepoNight => r !== undefined);
  return all.findLast((r) => r.scout !== undefined) ?? all.at(-1) ?? repoNight(repo, []);
}

export function readLog(path: string): TimedEntry[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split("\n").flatMap((line) => {
    try {
      return [JSON.parse(line) as TimedEntry];
    } catch {
      return []; // Blank, or cut short when the process was killed.
    }
  });
}

export function repoNight(repo: string, records: StepRecord[]): RepoNight {
  const result = (stage: string) => records.find((r) => r.repo === repo && r.stage === stage && r.status === "done")?.result;
  const reporter = result("reporter") as { note?: string; agentError?: string | null } | undefined;
  return {
    repo,
    scout: result("scout") as unknown as ScoutReport | undefined,
    fixer: result("fixer") as unknown as FixReport | undefined,
    note: reporter?.note,
    noteError: reporter?.agentError,
    unfinished: ["scout", "fixer", "reporter"].filter((stage) => result(stage) === undefined),
  };
}
