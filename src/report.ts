// Turns the facts of a night into the page model that both report formats render.
import type { Fix } from "./fixer.ts";
import type { Night, RepoNight } from "./night.ts";
import type { Finding } from "./scout.ts";
import { ROOT, SEVERITIES, folderOf } from "./tools/result.ts";
import type { CheckName, CheckStatus, Severity } from "./tools/result.ts";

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
  /** How the passes of the night went, and what changed between the first and the last. */
  passes: string[];
  repos: RepoSection[];
  fixed: Row[];
  human: Row[];
  wrong: string[];
}

export const REPO_COLUMNS = ["Check", "Result", "Fixed", "Needs you"];
export const FIXED_COLUMNS = ["Repo", "Change", "Patch"];
export const HUMAN_COLUMNS = ["Severity", "Repo", "What", "Why it is yours"];

/** Said wherever the npm checks were skipped: the gap is in what Night Watch looks at, not in the repo. */
export const NO_PACKAGE = "no package.json in the repo or the two folder levels below it";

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

function packageName({ data }: Finding): string {
  const folder = folderOf(data);
  return folder === ROOT ? String(data.package) : `${folder}/${String(data.package)}`;
}

function names(findings: Finding[], max = 4): string {
  const all = findings.map(packageName);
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

/** One check in one place: the whole repo, or one package folder of an npm check. */
interface CheckPart {
  check: CheckName;
  label: string;
  status: CheckStatus;
  summary: string;
  /** Set for a package folder, so its findings can be told apart. */
  folder?: string;
}

/** Every check of a repo, with an npm check that ran in several package folders split into one part each. */
export function checkParts(repo: RepoNight): CheckPart[] {
  return (repo.scout?.checks ?? []).flatMap(({ check, status, summary, folders }): CheckPart[] => {
    if (!folders) return [{ check, label: LABELS[check], status, summary }];
    return folders.map((f) => ({ check, label: `${LABELS[check]} (${f.folder})`, status: f.status, summary: f.summary, folder: f.folder }));
  });
}

function partRow(repo: RepoNight, part: CheckPart): Row {
  const { check, label, status, summary } = part;
  if (status === "skipped" || status === "error") {
    const why = status === "error" ? "Could not run" : "Not checked";
    return { cells: [label, clip(`${why}: ${summary}`, 120), "–", "–"], tone: "warn" };
  }
  const here = (f: Finding) => f.check === check && (part.folder === undefined || folderOf(f.data) === part.folder);
  const total = repo.scout?.findings.filter(here).length ?? 0;
  const open = openFindings(repo).filter(here);
  const serious = open.length > 0 && SEVERITIES.indexOf(worst(open)) >= SEVERITIES.indexOf("high");
  const tone = open.length === 0 ? "good" : serious ? "bad" : "warn";
  const cells = [label, clip(summary, 120), total > 0 ? String(total - open.length) : "–", total > 0 ? String(open.length) : "–"];
  return { cells, tone };
}

function checkRows(repo: RepoNight, check: CheckName): Row[] {
  const parts = checkParts(repo).filter((part) => part.check === check);
  if (parts.length === 0) return [{ cells: [LABELS[check], "Not checked", "–", "–"], tone: "bad" }];
  return parts.map((part) => partRow(repo, part));
}

function repoSection(repo: RepoNight, date: string): RepoSection {
  const { fixer } = repo;
  const sync = repo.scout?.checks.find((c) => c.check === "sync")?.summary;
  return {
    repo: repo.repo,
    subtitle: sync ?? "Not checked tonight",
    note: repo.note ?? null,
    rows: SHOWN.flatMap((check) => checkRows(repo, check)),
    apply: keptFixes(repo).length > 0 ? `git am <night-watch>/runs/${date}/patches/${repo.repo}/*.patch` : null,
    pullRequest: fixer?.pullRequest ?? null,
  };
}

/** Events after which the process is still busy: a new start that follows one of them means it was killed. */
const BUSY = new Set(["start", "pass_start", "pass_wait"]);
const AT_REST = new Set(["pass_finish", "night_end"]);

/** Restarts: a "start" line while the process was in a pass or waiting for the next one. */
function interruptions(log: Night["log"]): string[] {
  const lines: string[] = [];
  let last: Night["log"][number] | undefined;
  let busy = false;
  for (const entry of log) {
    if (entry.event === "start" && busy && last) {
      const kept = count(Number(entry.resumedDoneSteps ?? 0), "finished step");
      lines.push(`The process stopped unexpectedly after ${clock(last.ts)} and was started again at ${clock(entry.ts)}; ${kept} kept.`);
    }
    if (BUSY.has(entry.event)) busy = true;
    if (AT_REST.has(entry.event)) busy = false;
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
      const pass = entry.pass === undefined ? "" : ` in pass ${String(entry.pass)}`;
      return `${entry.repo}: ${entry.stage} failed${pass} at ${clock(entry.ts)} (${clip(String(entry.error))}). ${outcome}`;
    });
}

function repoTrouble(repo: RepoNight): string[] {
  const { scout, fixer } = repo;
  const name = repo.repo;
  const lines: string[] = [];
  const parts = checkParts(repo);
  for (const part of parts.filter((p) => p.status === "error")) {
    lines.push(`${name}: the ${part.label} check could not run (${clip(part.summary)}).`);
  }
  const skipped = parts.filter((p) => p.status === "skipped");
  for (const reason of new Set(skipped.map((p) => p.summary))) {
    const which = skipped.filter((p) => p.summary === reason).map((p) => p.label);
    const where = reason === "no package.json" ? NO_PACKAGE : reason;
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

const shortSha = (repo: RepoNight) => /at ([0-9a-f]{7,40})/.exec(repo.scout?.checks.find((c) => c.check === "sync")?.summary ?? "")?.[1];
const testsState = (repo: RepoNight) => repo.scout?.checks.find((c) => c.check === "tests")?.summary ?? "not checked";

function titles(findings: Finding[], max = 3): string {
  const all = findings.map((f) => clip(f.title, 60));
  return all.length > max ? `${all.slice(0, max).join(", ")} and ${all.length - max} more` : all.join(", ");
}

/** What differs in one repo between two passes, in plain words. */
export function repoChanges(first: RepoNight, last: RepoNight): string[] {
  const changes: string[] = [];
  const [was, now] = [shortSha(first), shortSha(last)];
  if (was !== now) changes.push(`new commits (${was ?? "?"} → ${now ?? "?"})`);
  const before = new Set(first.scout?.findings.map((f) => f.id));
  const after = new Set(last.scout?.findings.map((f) => f.id));
  const added = (last.scout?.findings ?? []).filter((f) => !before.has(f.id));
  const gone = (first.scout?.findings ?? []).filter((f) => !after.has(f.id));
  if (added.length > 0) changes.push(`${count(added.length, "new finding")}: ${titles(added)}`);
  if (gone.length > 0) changes.push(`${count(gone.length, "finding")} gone: ${titles(gone)}`);
  if (testsState(first) !== testsState(last)) changes.push(`tests went from "${testsState(first)}" to "${testsState(last)}"`);
  const [fixesBefore, fixesAfter] = [keptFixes(first).length, keptFixes(last).length];
  if (fixesBefore !== fixesAfter) changes.push(`verified fixes went from ${fixesBefore} to ${fixesAfter}`);
  return changes;
}

function passSpan(passes: NonNullable<Night["passes"]>): string {
  const finished = passes.filter((p) => p.finishedAt).length;
  const first = passes[0]?.startedAt;
  const end = passes.at(-1)?.finishedAt ?? passes.at(-1)?.startedAt;
  const span = first && end ? ` from ${clock(first)} to ${clock(end)}` : "";
  return `${count(passes.length, "pass", "passes")}${span}; ${finished} finished.`;
}

/** One line on the passes, then one per repo on what changed between its first and its last checked pass. */
function acrossTheNight(night: Night): string[] {
  const passes = night.passes ?? [];
  if (passes.length === 0) return [];
  const lines = [passSpan(passes)];
  for (const { repo } of night.repos) {
    const seen = passes.filter((p) => p.repos.some((r) => r.repo === repo && r.scout));
    const first = seen[0];
    const last = seen.at(-1);
    if (!first || !last) lines.push(`${repo}: not checked in any pass.`);
    else if (first === last) lines.push(`${repo}: checked in pass ${first.n} only, so there is nothing to compare yet.`);
    else {
      const find = (p: typeof first) => p.repos.find((r) => r.repo === repo) as RepoNight;
      const changes = repoChanges(find(first), find(last));
      lines.push(`${repo}, pass ${first.n} to pass ${last.n}: ${changes.length > 0 ? changes.join("; ") : "no change"}.`);
    }
  }
  return lines;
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
    passes: acrossTheNight(night),
    repos: night.repos.map((repo) => repoSection(repo, night.date)),
    fixed,
    human,
    wrong,
  };
}
