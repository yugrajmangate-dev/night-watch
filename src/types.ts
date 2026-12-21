export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export const STAGES = ["scout", "fixer", "reporter"] as const;
export type Stage = (typeof STAGES)[number];

export interface RepoConfig {
  name: string;
  url: string;
  branch: string;
}

export interface WatchConfig {
  repos: RepoConfig[];
}

/** One unit of work: a stage applied to a repo. */
export interface StepId {
  repo: string;
  stage: string;
}

export type StepStatus = "queued" | "running" | "done" | "failed";

export interface StepRecord extends StepId {
  status: StepStatus;
  attempts: number;
  startedAt: string;
  finishedAt?: string;
  result?: Json;
  error?: string;
}

export interface StepContext extends StepId {
  repoConfig: RepoConfig;
  /** Results of the earlier stages of the same repo, keyed by stage name. */
  previous: Record<string, Json | undefined>;
}

export type StepHandler = (ctx: StepContext) => Promise<Json> | Json;
export type StepHandlers = Record<string, StepHandler>;

export interface LogEntry {
  event: string;
  [key: string]: Json | undefined;
}
