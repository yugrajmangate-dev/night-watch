import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tail } from "./exec.ts";
import type { RunCommand } from "./exec.ts";
import { checked, notRun } from "./result.ts";
import type { CheckResult, Issue, Severity } from "./result.ts";

export interface PackageJson {
  scripts?: Record<string, string>;
}

export function readPackageJson(dir: string): PackageJson | undefined {
  const path = join(dir, "package.json");
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as PackageJson) : undefined;
}

/**
 * The folders that hold a package.json, relative to `dir`: the root and up to `maxDepth` levels below it.
 * node_modules and hidden folders are skipped. With no package.json anywhere, the root alone is returned,
 * so the checks can say so.
 */
export function packageFolders(dir: string, maxDepth = 2): string[] {
  const found: string[] = [];
  const walk = (rel: string, depth: number) => {
    if (existsSync(join(dir, rel, "package.json"))) found.push(rel);
    if (depth >= maxDepth) return;
    const entries = readdirSync(join(dir, rel), { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      walk(rel === "." ? entry.name : `${rel}/${entry.name}`, depth + 1);
    }
  };
  walk(".", 0);
  return found.length > 0 ? found : ["."];
}

/** Install dependencies without touching the lockfile, so the checks see what the repo really uses. */
export async function installDeps(dir: string, run: RunCommand): Promise<void> {
  if (!readPackageJson(dir)) return;
  const locked = existsSync(join(dir, "package-lock.json"));
  const args = locked ? ["ci"] : ["install", "--no-package-lock"];
  const result = await run("npm", [...args, "--no-audit", "--no-fund"], { cwd: dir, timeoutMs: 600_000 });
  if (result.code !== 0) throw new Error(`npm ${args[0]} failed: ${tail(result, 400)}`);
}

type JsonObject = Record<string, unknown>;

/** npm exits 1 when it has something to report, so the JSON decides, not the exit code. */
async function npmJson(dir: string, command: string, run: RunCommand): Promise<JsonObject> {
  const result = await run("npm", [command, "--json"], { cwd: dir, timeoutMs: 180_000 });
  let json: unknown;
  try {
    json = JSON.parse(result.stdout.trim() || (result.code === 0 ? "{}" : ""));
  } catch {
    throw new Error(`npm ${command} gave no JSON: ${tail(result, 400)}`);
  }
  const error = (json as { error?: { code?: string; summary?: string } }).error;
  if (error) throw new Error(`npm ${command} failed: ${error.code ?? ""} ${error.summary ?? ""}`.trim());
  return json as JsonObject;
}

export type UpdateType = "major" | "minor" | "patch" | "unknown";

export function updateType(from: string | undefined, to: string): UpdateType {
  const parse = (v: string | undefined) => /^(\d+)\.(\d+)\.(\d+)/.exec(v ?? "")?.slice(1);
  const a = parse(from);
  const b = parse(to);
  if (!a || !b) return "unknown";
  if (a[0] !== b[0]) return "major";
  return a[1] !== b[1] ? "minor" : "patch";
}

interface OutdatedEntry {
  current?: string;
  wanted: string;
  latest: string;
}

export function parseOutdated(json: JsonObject): Issue[] {
  return Object.entries(json).map(([name, raw]) => {
    // npm gives a list when a workspace holds the same package at several places.
    const entry = (Array.isArray(raw) ? raw[0] : raw) as OutdatedEntry;
    const type = updateType(entry.current, entry.latest);
    return {
      id: `outdated:${name}`,
      title: `${name} ${entry.current ?? "(not installed)"} can go to ${entry.latest}`,
      severity: type === "major" ? "medium" : "low",
      reason: `A ${type} update is available.`,
      data: { package: name, current: entry.current ?? null, wanted: entry.wanted, latest: entry.latest, update: type },
    };
  });
}

const AUDIT_SEVERITY: Record<string, Severity> = {
  info: "low",
  low: "low",
  moderate: "medium",
  high: "high",
  critical: "critical",
};

interface Vulnerability {
  severity: string;
  isDirect?: boolean;
  range?: string;
  via?: (string | { title?: string; url?: string })[];
  fixAvailable?: boolean | { name: string; version: string; isSemVerMajor?: boolean };
}

export function parseAudit(json: JsonObject): Issue[] {
  const vulnerabilities = (json.vulnerabilities ?? {}) as Record<string, Vulnerability>;
  return Object.entries(vulnerabilities).map(([name, v]) => {
    const advisory = v.via?.find((via) => typeof via === "object");
    const fix = typeof v.fixAvailable === "object" ? v.fixAvailable : undefined;
    return {
      id: `audit:${name}`,
      title: `${name} has a known ${v.severity} vulnerability`,
      severity: AUDIT_SEVERITY[v.severity] ?? "medium",
      reason: advisory?.title ?? `Depends on a vulnerable package (${(v.via ?? []).join(", ")}).`,
      data: {
        package: name,
        direct: v.isDirect ?? false,
        range: v.range ?? null,
        advisory: advisory?.url ?? null,
        fixAvailable: Boolean(v.fixAvailable),
        fix: fix ? { package: fix.name, version: fix.version, major: fix.isSemVerMajor ?? false } : null,
      },
    };
  });
}

export async function checkOutdated(dir: string, run: RunCommand): Promise<CheckResult> {
  if (!readPackageJson(dir)) return notRun("outdated", "skipped", "no package.json");
  const issues = parseOutdated(await npmJson(dir, "outdated", run));
  return checked("outdated", issues, `${issues.length} outdated packages`);
}

export async function checkAudit(dir: string, run: RunCommand): Promise<CheckResult> {
  if (!readPackageJson(dir)) return notRun("audit", "skipped", "no package.json");
  if (!existsSync(join(dir, "package-lock.json"))) return notRun("audit", "skipped", "no package-lock.json to audit");
  const issues = parseAudit(await npmJson(dir, "audit", run));
  return checked("audit", issues, `${issues.length} vulnerable packages`);
}

export async function checkTests(dir: string, run: RunCommand, timeoutMs = 600_000): Promise<CheckResult> {
  const pkg = readPackageJson(dir);
  if (!pkg) return notRun("tests", "skipped", "no package.json");
  const script = pkg.scripts?.test;
  if (!script || script.includes("no test specified")) {
    const reason = "Nothing verifies that a change is safe.";
    const missing: Issue = { id: "tests:missing", title: "No test script", severity: "medium", reason, data: {} };
    return checked("tests", [missing], "no test script in package.json");
  }
  const result = await run("npm", ["test"], { cwd: dir, timeoutMs });
  if (result.code === 0) return checked("tests", [], "npm test passed");
  const title = result.timedOut ? `npm test did not finish in ${timeoutMs / 1000} s` : "npm test fails";
  const issue: Issue = {
    id: "tests:failing",
    title,
    severity: "high",
    reason: "The main branch does not pass its own tests.",
    data: { exitCode: result.code, timedOut: result.timedOut, output: tail(result) },
  };
  return checked("tests", [issue], title);
}
