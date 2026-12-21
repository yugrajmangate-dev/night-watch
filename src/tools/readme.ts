import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { readPackageJson } from "./npm.ts";
import { checked, notRun } from "./result.ts";
import type { CheckResult, Issue } from "./result.ts";

export const LINK_TIMEOUT_MS = 10_000;
const MAX_LINKS = 100;
const CONCURRENCY = 5;

export function readmeName(dir: string): string | undefined {
  return readdirSync(dir).find((file) => /^readme(\.md|\.markdown)?$/i.test(file));
}

function readReadme(dir: string): string | undefined {
  const name = readmeName(dir);
  return name ? readFileSync(join(dir, name), "utf8") : undefined;
}

/** Fenced blocks and inline code, which hold commands and examples rather than prose. */
const CODE = /^(```|~~~)[^\n]*\n[\s\S]*?^\1|`[^`\n]+`/gm;
const URL_IN_TEXT = /https?:\/\/(?:[^\s<>"'`()[\]]|\([^\s()]*\))+/g;

/** Hosts that only make sense on the reader's machine, or that are placeholders. */
export function isPublicUrl(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const host = new URL(url).hostname;
  if (/^(\[|127\.|10\.|0\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) return false;
  return host.includes(".") && !/(^|\.)(example\.(com|org|net)|local|localhost|internal|test)$/.test(host);
}

export function extractLinks(readme: string): string[] {
  const urls = readme.replace(CODE, " ").match(URL_IN_TEXT) ?? [];
  return [...new Set(urls.map((url) => url.replace(/[.,;:!?*]+$/, "")))].filter(isPublicUrl);
}

type LinkState = "alive" | "dead" | "unclear" | "unreachable";

export async function headLink(url: string, fetchFn: typeof fetch): Promise<{ url: string; state: LinkState; detail: string }> {
  try {
    const res = await fetchFn(url, {
      method: "HEAD",
      redirect: "follow",
      headers: { "user-agent": "night-watch-link-check" },
      signal: AbortSignal.timeout(LINK_TIMEOUT_MS),
    });
    // Many live sites refuse HEAD or bots (403, 405, 429, 5xx), so only "gone" answers count as dead.
    const gone = res.status === 404 || res.status === 410;
    const state = res.ok ? "alive" : gone ? "dead" : "unclear";
    return { url, state, detail: `HTTP ${res.status}` };
  } catch (err) {
    const { name, cause } = err as Error & { cause?: { code?: string } };
    return { url, state: "unreachable", detail: cause?.code ?? name };
  }
}

export async function checkLinks(dir: string, fetchFn: typeof fetch = fetch): Promise<CheckResult> {
  const readme = readReadme(dir);
  if (readme === undefined) return notRun("links", "skipped", "no README");
  const all = extractLinks(readme);
  if (all.length === 0) return checked("links", [], "no public links in the README");
  const links = all.slice(0, MAX_LINKS);

  const results: Awaited<ReturnType<typeof headLink>>[] = [];
  for (let i = 0; i < links.length; i += CONCURRENCY) {
    results.push(...(await Promise.all(links.slice(i, i + CONCURRENCY).map((url) => headLink(url, fetchFn)))));
  }
  if (results.length > 0 && results.every((r) => r.state === "unreachable")) {
    return notRun("links", "error", `none of ${results.length} links could be reached; the network looks down`);
  }

  // A host name that does not exist is as dead as a 404. A timeout is not proof.
  const dead = results.filter((r) => r.state === "dead" || r.detail === "ENOTFOUND");
  const alive = results.filter((r) => r.state === "alive").length;
  const issues = dead.map(({ url, detail }): Issue => ({
    id: `links:${url}`,
    title: `Dead README link: ${url}`,
    severity: "low",
    reason: `The link answers with ${detail}.`,
    data: { url, detail },
  }));
  const unclear = results.length - alive - dead.length;
  const skipped = all.length - links.length;
  const summary = `${links.length} links checked: ${alive} alive, ${dead.length} dead, ${unclear} unclear`;
  return checked("links", issues, skipped > 0 ? `${summary}, ${skipped} not checked` : summary);
}

/** Names after `npm run` anywhere, plus `npm test` and `npm start`. */
export function readmeScripts(readme: string): string[] {
  const runs = [...readme.matchAll(/\b(?:npm|pnpm|yarn) run ([A-Za-z0-9][\w:.-]*)/g)].map((m) => m[1] as string);
  const short = [...readme.matchAll(/\b(?:npm|pnpm|yarn) (test|start)\b/g)].map((m) => m[1] as string);
  return [...new Set([...runs, ...short].map((name) => name.replace(/[.:-]+$/, "")))];
}

const ENV_NAME = "[A-Z][A-Z0-9]*_[A-Z0-9_]*[A-Z0-9]";

/** Ways code uses an env var: NAME=value, process.env.NAME, process.env["NAME"], $NAME and ${NAME}. */
const ENV_IN_CODE = [
  new RegExp(`(?<![\\w./$-])(${ENV_NAME})=(?!=)`, "g"),
  new RegExp(`\\benv(?:\\.|\\[["'])(${ENV_NAME})\\b`, "g"),
  new RegExp(`\\$\\{?(${ENV_NAME})\\b`, "g"),
];

function captures(text: string, pattern: RegExp): string[] {
  return [...text.matchAll(pattern)].map((m) => m[1] as string);
}

/** Names in the first column of tables whose first heading speaks of variables. */
function envTableNames(readme: string): string[] {
  const names: string[] = [];
  let inEnvTable = false;
  let previousWasRow = false;
  for (const line of readme.split("\n")) {
    const isRow = line.trimStart().startsWith("|");
    const first = isRow ? (line.split("|")[1] ?? "").trim() : "";
    if (isRow && !previousWasRow) inEnvTable = /\b(variables?|env|environment)\b/i.test(first);
    else if (isRow && inEnvTable) names.push(...captures(first, new RegExp(`^\`?(${ENV_NAME})\`?$`, "g")));
    previousWasRow = isRow;
  }
  return names;
}

/** Names in inline code of their own, on a line that speaks of setting them: "Set `API_TOKEN` first". */
function envNamesInProse(readme: string): string[] {
  const lines = readme.split("\n").filter((line) => /\b(set|export|env|environment|variables?)\b/i.test(line));
  return captures(lines.join("\n"), new RegExp(`\`(${ENV_NAME})\``, "g"));
}

/**
 * UPPER_SNAKE names the README uses as env vars. The shape of a name is not enough: file names such as
 * docs/PROJECT_STATUS.md and plain constants look the same.
 */
export function readmeEnvVars(readme: string): string[] {
  const code = (readme.match(CODE) ?? []).join("\n");
  const inCode = ENV_IN_CODE.flatMap((pattern) => captures(code, pattern));
  return [...new Set([...inCode, ...envTableNames(readme), ...envNamesInProse(readme)])];
}

function exampleEnvVars(dir: string): string[] | undefined {
  const path = join(dir, ".env.example");
  if (!existsSync(path)) return undefined;
  // A commented-out assignment still documents an optional variable.
  return [...readFileSync(path, "utf8").matchAll(/^\s*#?\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=/gm)].map((m) => m[1] as string);
}

function driftIssue(kind: string, name: string, title: string, reason: string): Issue {
  const severity = kind === "script_missing" ? "medium" : "low";
  return { id: `docs_drift:${kind}:${name}`, title, severity, reason, data: { kind, name } };
}

export function checkDocsDrift(dir: string): CheckResult {
  const readme = readReadme(dir);
  if (readme === undefined) return notRun("docs_drift", "skipped", "no README");
  const issues: Issue[] = [];

  const pkg = readPackageJson(dir);
  const scripts = pkg ? readmeScripts(readme) : [];
  for (const name of scripts) {
    // `npm start` falls back to server.js when there is no script.
    const fallback = name === "start" && existsSync(join(dir, "server.js"));
    if (pkg?.scripts?.[name] !== undefined || fallback) continue;
    const reason = "Following the README fails at this command.";
    issues.push(driftIssue("script_missing", name, `README names script "${name}", which package.json lacks`, reason));
  }

  const documented = readmeEnvVars(readme);
  const example = exampleEnvVars(dir);
  for (const name of documented.filter((v) => !example?.includes(v))) {
    const where = example ? ".env.example lacks it" : "there is no .env.example";
    issues.push(driftIssue("env_missing", name, `README names ${name}, but ${where}`, "A new user will not know to set it."));
  }
  for (const name of (example ?? []).filter((v) => !new RegExp(`\\b${v}\\b`).test(readme))) {
    issues.push(driftIssue("env_undocumented", name, `${name} is in .env.example but not in the README`, "The variable is not explained."));
  }
  return checked("docs_drift", issues, `${scripts.length} scripts and ${documented.length} env vars compared, ${issues.length} mismatches`);
}
