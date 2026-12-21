// Turns the facts of a night into the page model that both report formats render.
import type { Fix } from "./fixer.ts";
import type { Night, RepoNight } from "./night.ts";
import type { Finding } from "./scout.ts";
import { SEVERITIES } from "./tools/result.ts";
import type { CheckName, Severity } from "./tools/result.ts";

export interface Row {
  cells: string[];
  tone: "good" | "warn" | "bad" | "quiet";
}

export interface RepoSection {
  repo: string;
  subtitle: string;
  note: string | null;
  rows: Row[];
  /** How to apply the patches, or null when there are none. */
  apply: string | null;
  pullRequest: string | null;
}

export interface ReportPage {
  date: string;
  subtitle: string;
  tldr: { label: string; text: string }[];
  repos: RepoSection[];
  fixed: Row[];
  human: Row[];
  wrong: string[];
}

export const REPO_COLUMNS = ["Check", "Result", "Fixed", "Needs you"];
export const FIXED_COLUMNS = ["Repo", "Change", "Patch"];
export const HUMAN_COLUMNS = ["Severity", "Repo", "What", "Why it is yours"];

/** Said wherever the npm checks were skipped: the gap is in Night Watch, not in the repo. */
export const NO_TOP_PACKAGE = "no package.json in the repo's top folder; Night Watch does not look in subfolders yet";

const LABELS: Record<CheckName, string> = {
  sync: "Sync",
  tests: "Tests",
  audit: "Vulnerabilities",
  outdated: "Dependencies",
  links: "README links",
  docs_drift: "README vs code",
};
/** The checks shown, in order of what a reader wants to know first. Sync is in the subtitle. */
const SHOWN: CheckName[] = ["tests", "audit", "outdated", "links", "docs_drift"];

export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const clip = (text: string, max = 200) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

function clock(ts: string): string {
  return new Date(ts).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}

export function keptFixes(repo: RepoNight): Fix[] {
  const kept = repo.fixer?.fixes.filter((fix) => fix.status === "kept") ?? [];
  return kept.sort((a, b) => (a.patch ?? "").localeCompare(b.patch ?? ""));
}

/** Findings no kept fix took care of. */
export function openFindings(repo: RepoNight): Finding[] {
  const closed = new Set([...keptFixes(repo).map((fix) => fix.id), ...(repo.fixer?.resolved ?? [])]);
  return (repo.scout?.findings ?? []).filter((finding) => !closed.has(finding.id));
}

function worst(findings: Finding[]): Severity {
  return SEVERITIES[Math.max(...findings.map((f) => SEVERITIES.indexOf(f.severity)))] as Severity;
}

function names(findings: Finding[], max = 4): string {
  const all = findings.map((f) => String(f.data.package));
  return all.length > max ? `${all.slice(0, max).join(", ")} and ${all.length - max} more` : all.join(", ");
}

function auditReason(findings: Finding[]): string {
  const isMajor = ({ data }: Finding) => (data.fix as { major?: boolean } | null)?.major === true;
  const none = findings.filter((f) => !f.data.fixAvailable).length;
  const major = findings.filter(isMajor).length;
  const easy = findings.length - none - major;
  const parts = [
    easy > 0 ? `${easy} may go away with npm audit fix, which Night Watch does not run` : "",
    major > 0 ? `${major} need a breaking update` : "",
    none > 0 ? `${none} have no fix yet` : "",
  ];
  return `${parts.filter(Boolean).join("; ")}.`;
}

function whyLeft(repo: RepoNight, finding: Finding): string {
  const fix = repo.fixer?.fixes.find((f) => f.id === finding.id);
  if (!fix) return finding.reason;
  return fix.status === "rejected" ? `Tried and undone: ${fix.detail}` : `Not tried: ${fix.detail}`;
}

/** Vulnerabilities and big updates become one row each, so a long npm list cannot bury the rest. */
function humanRows(repo: RepoNight): { severity: Severity; row: Row }[] {
  const open = openFindings(repo);
  const tried = new Set(repo.fixer?.fixes.map((fix) => fix.id));
  const audit = open.filter((f) => f.check === "audit");
  const updates = open.filter((f) => f.check === "outdated" && !tried.has(f.id));
  const single = open.filter((f) => !audit.includes(f) && !updates.includes(f));
  const make = (findings: Finding[], what: string, why: string) => {
    const severity = worst(findings);
    const tone: Row["tone"] = severity === "low" ? "quiet" : severity === "medium" ? "warn" : "bad";
    return { severity, row: { cells: [severity, repo.repo, clip(what), clip(why)], tone } };
  };
  const rows = single.map((f) => make([f], f.title, whyLeft(repo, f)));
  if (audit.length > 0) {
    rows.push(make(audit, `${count(audit.length, "vulnerable package")}: ${names(audit)}`, auditReason(audit)));
  }
  if (updates.length > 0) {
    const why = "Major or 0.x updates can break things; read the changelogs first.";
    rows.push(make(updates, `${count(updates.length, "bigger update")}: ${names(updates)}`, why));
  }
  return rows;
}

function checkRow(repo: RepoNight, check: CheckName): Row {
  const result = repo.scout?.checks.find((c) => c.check === check);
  if (!result) return { cells: [LABELS[check], "Not checked", "–", "–"], tone: "bad" };
  if (result.status === "skipped" || result.status === "error") {
    const why = result.status === "error" ? "Could not run" : "Not checked";
    return { cells: [LABELS[check], clip(`${why}: ${result.summary}`, 120), "–", "–"], tone: "warn" };
  }
  const total = repo.scout?.findings.filter((f) => f.check === check).length ?? 0;
  const open = openFindings(repo).filter((f) => f.check === check);
  const serious = open.length > 0 && SEVERITIES.indexOf(worst(open)) >= SEVERITIES.indexOf("high");
  const tone = open.length === 0 ? "good" : serious ? "bad" : "warn";
  const cells = [LABELS[check], clip(result.summary, 120), total > 0 ? String(total - open.length) : "–", total > 0 ? String(open.length) : "–"];
  return { cells, tone };
}

function repoSection(repo: RepoNight, date: string): RepoSection {
  const { fixer } = repo;
  const sync = repo.scout?.checks.find((c) => c.check === "sync")?.summary;
  return {
    repo: repo.repo,
    subtitle: sync ?? "Not checked tonight",
    note: repo.note ?? null,
    rows: SHOWN.map((check) => checkRow(repo, check)),
    apply: keptFixes(repo).length > 0 ? `git am <night-watch>/runs/${date}/patches/${repo.repo}/*.patch` : null,
    pullRequest: fixer?.pullRequest ?? null,
  };
}

/** Restarts: a "start" line that follows another one with no "pass_finish" between them. */
function interruptions(log: Night["log"]): string[] {
  const lines: string[] = [];
  let last: Night["log"][number] | undefined;
  let open = false;
  for (const entry of log) {
    if (entry.event === "start") {
      if (open && last) {
        const kept = count(Number(entry.resumedDoneSteps ?? 0), "finished step");
        lines.push(`The process stopped before the pass was done, after ${clock(last.ts)} and was started again at ${clock(entry.ts)}; ${kept} kept.`);
      }
      open = true;
    }
    if (entry.event === "pass_finish") open = false;
    last = entry;
  }
  return lines;
}

function stepErrors(night: Night): string[] {
  return night.log
    .filter((entry) => entry.event === "step_error")
    .map((entry) => {
      const repo = night.repos.find((r) => r.repo === entry.repo);
      const outcome = repo?.unfinished.includes(String(entry.stage)) ? "It did not recover." : "A later try worked.";
      return `${entry.repo}: ${entry.stage} failed at ${clock(entry.ts)} (${clip(String(entry.error))}). ${outcome}`;
    });
}

function repoTrouble(repo: RepoNight): string[] {
  const { scout, fixer } = repo;
  const name = repo.repo;
  const lines: string[] = [];
  for (const check of scout?.checks.filter((c) => c.status === "error") ?? []) {
    lines.push(`${name}: the ${LABELS[check.check]} check could not run (${clip(check.summary)}).`);
  }
  const skipped = scout?.checks.filter((c) => c.status === "skipped") ?? [];
  for (const reason of new Set(skipped.map((c) => c.summary))) {
    const which = skipped.filter((c) => c.summary === reason).map((c) => LABELS[c.check]);
    const where = reason === "no package.json" ? NO_TOP_PACKAGE : reason;
    lines.push(`${name}: blind spot, not checked: ${which.join(", ")} (${where}).`);
  }
  if (scout?.agentError) lines.push(`${name}: Scout's model failed, so fixed rules rated the findings (${clip(scout.agentError)}).`);
  if (fixer?.agentError) lines.push(`${name}: Fixer's model failed, so code went through the list on its own (${clip(fixer.agentError)}).`);
  if (repo.noteError) lines.push(`${name}: the Reporter's note was not usable, so a plain summary stands in (${clip(repo.noteError)}).`);
  if (fixer?.blocked) lines.push(`${name}: no fix was tried: ${clip(fixer.blocked)}.`);
  for (const fix of fixer?.fixes.filter((f) => f.status === "rejected") ?? []) {
    lines.push(`${name}: a fix was tried and undone: ${clip(fix.detail)}.`);
  }
  if (fixer?.auditError) lines.push(`${name}: vulnerabilities were not checked again after the fixes (${clip(fixer.auditError)}).`);
  if (fixer?.pushError) lines.push(`${name}: the draft pull request was not opened (${clip(fixer.pushError)}). The patches are still here.`);
  return lines;
}

function troubles(night: Night): string[] {
  const lines = night.finished ? [] : ["This report was written while the pass was still going; later steps are missing."];
  lines.push(...interruptions(night.log), ...stepErrors(night), ...night.repos.flatMap(repoTrouble));
  const retries = night.log.filter((entry) => entry.event === "model_retry").length;
  if (retries > 0) lines.push(`The model was busy or rate-limited; ${count(retries, "call")} had to be sent again.`);
  return lines;
}

function tldr(night: Night, human: Row[], wrong: string[]): ReportPage["tldr"] {
  const checks = night.repos.map((repo) => repo.scout?.checks.filter((c) => c.check !== "sync") ?? []);
  const ran = checks.flat().filter((c) => c.status === "ok" || c.status === "issues").length;
  const passing = night.repos.filter((r) => r.scout?.checks.some((c) => c.check === "tests" && c.status === "ok")).map((r) => r.repo);
  const fixes = night.repos.flatMap(keptFixes).length;
  const cleared = night.repos.flatMap((repo) => repo.fixer?.resolved ?? []).length;
  const bonus = cleared > 0 ? ` Together they clear ${count(cleared, "vulnerable package")}.` : "";
  const prs = night.repos.filter((repo) => repo.fixer?.pullRequest).length;
  const pushed = prs > 0 ? count(prs, "draft PR") + " opened" : "nothing was pushed";
  const top = human[0];
  const needs = top ? `${count(human.length, "item")}, first: ${top.cells[2]?.split(": ")[0]} in ${top.cells[1]}.` : "nothing tonight.";
  const trouble = wrong.length > 0 ? `${count(wrong.length, "thing")} went wrong or was missed, listed below.` : "The night itself had no trouble.";
  return [
    {
      label: "Checked",
      text: `${count(night.repos.length, "repo")}, ${ran} of ${night.repos.length * SHOWN.length} checks ran. Tests pass in: ${passing.join(", ") || "none"}.`,
    },
    { label: "Fixed", text: fixes > 0 ? `${count(fixes, "change")}, each kept only after npm test passed; ${pushed}.${bonus}` : `nothing; ${pushed}.` },
    { label: "Needs you", text: `${needs} ${trouble}` },
  ];
}

function subtitle(night: Night): string {
  const first = night.log[0];
  const last = night.log.at(-1);
  const calls = Math.max(0, ...night.log.map((entry) => Number(entry.modelCallsTonight ?? 0)));
  const time = first && last ? `${clock(first.ts)} to ${clock(last.ts)}, ` : "";
  return `${time}${count(calls, "model call")}`;
}

export function buildReport(night: Night): ReportPage {
  const human = night.repos
    .flatMap(humanRows)
    .sort((a, b) => SEVERITIES.indexOf(b.severity) - SEVERITIES.indexOf(a.severity))
    .map(({ row }) => row);
  const fixed = night.repos.flatMap((repo) =>
    keptFixes(repo).map((fix): Row => ({ cells: [repo.repo, clip(fix.detail), fix.patch ?? ""], tone: "good" })),
  );
  const wrong = troubles(night);
  return {
    date: night.date,
    subtitle: subtitle(night),
    tldr: tldr(night, human, wrong),
    repos: night.repos.map((repo) => repoSection(repo, night.date)),
    fixed,
    human,
    wrong,
  };
}
