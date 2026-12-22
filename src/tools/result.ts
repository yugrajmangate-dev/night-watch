import type { Json } from "../types.ts";

export const SEVERITIES = ["low", "medium", "high", "critical"] as const;
export type Severity = (typeof SEVERITIES)[number];

export const CHECKS = ["sync", "outdated", "audit", "tests", "links", "docs_drift"] as const;
export type CheckName = (typeof CHECKS)[number];

/** One fact a check found. `severity` and `reason` are the rule-based defaults the agent may revise. */
export interface Issue {
  id: string;
  title: string;
  severity: Severity;
  reason: string;
  /** Structured details for the Fixer. */
  data: { [key: string]: Json };
}

export type CheckStatus = "ok" | "issues" | "skipped" | "error";

/** The result of an npm check in one package folder, relative to the repo root. */
export interface FolderResult {
  folder: string;
  status: CheckStatus;
  summary: string;
}

/** `error` means the check could not run, which is not the same as finding nothing. */
export interface CheckResult {
  check: CheckName;
  status: CheckStatus;
  summary: string;
  issues: Issue[];
  /** Set when the check ran in package folders below the repo root: one entry per folder. */
  folders?: FolderResult[];
}

/** The repo root, as a package folder. */
export const ROOT = ".";

/** The package folder an issue belongs to; the root when it does not say. */
export function folderOf(data: Issue["data"]): string {
  return typeof data.folder === "string" ? data.folder : ROOT;
}

/** Tag the issues of a check that ran in `folder`, so ids stay unique across folders. The root is left as is. */
export function inFolder(result: CheckResult, folder: string): CheckResult {
  if (folder === ROOT) return result;
  const issues = result.issues.map((issue) => ({
    ...issue,
    id: issue.id.replace(/^([^:]+):/, `$1:${folder}/`),
    title: `${folder}: ${issue.title}`,
    data: { ...issue.data, folder },
  }));
  return { ...result, issues };
}

const STATUS_ORDER: CheckStatus[] = ["issues", "error", "ok", "skipped"];

/** One result for a check that ran in several folders. A single root folder gives back its result unchanged. */
export function combine(check: CheckName, parts: { folder: string; result: CheckResult }[]): CheckResult {
  const only = parts[0];
  if (parts.length === 1 && only?.folder === ROOT) return only.result;
  const status = STATUS_ORDER.find((s) => parts.some((p) => p.result.status === s)) ?? "skipped";
  return {
    check,
    status,
    summary: parts.map(({ folder, result }) => `${folder}: ${result.summary}`).join("; "),
    issues: parts.flatMap((p) => p.result.issues),
    folders: parts.map(({ folder, result }) => ({ folder, status: result.status, summary: result.summary })),
  };
}

export function checked(check: CheckName, issues: Issue[], summary: string): CheckResult {
  return { check, status: issues.length > 0 ? "issues" : "ok", summary, issues };
}

export function notRun(check: CheckName, status: "skipped" | "error", summary: string): CheckResult {
  return { check, status, summary, issues: [] };
}
