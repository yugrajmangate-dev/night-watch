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

/** `error` means the check could not run, which is not the same as finding nothing. */
export interface CheckResult {
  check: CheckName;
  status: "ok" | "issues" | "skipped" | "error";
  summary: string;
  issues: Issue[];
}

export function checked(check: CheckName, issues: Issue[], summary: string): CheckResult {
  return { check, status: issues.length > 0 ? "issues" : "ok", summary, issues };
}

export function notRun(check: CheckName, status: "skipped" | "error", summary: string): CheckResult {
  return { check, status, summary, issues: [] };
}
