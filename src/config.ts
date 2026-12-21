import { existsSync, readFileSync } from "node:fs";
import type { RepoConfig, WatchConfig } from "./types.ts";

const NAME_RE = /^[A-Za-z0-9._-]+$/;

function fail(msg: string): never {
  throw new Error(`watch.json: ${msg}`);
}

function parseRepo(raw: unknown, index: number): RepoConfig {
  if (typeof raw !== "object" || raw === null) fail(`repos[${index}] must be an object`);
  const { name, url, branch } = raw as Record<string, unknown>;
  if (typeof name !== "string" || !NAME_RE.test(name)) fail(`repos[${index}].name must match ${NAME_RE}`);
  if (typeof url !== "string" || !url.startsWith("https://")) fail(`repos[${index}].url must be an https URL`);
  if (branch !== undefined && (typeof branch !== "string" || branch === "")) {
    fail(`repos[${index}].branch must be a non-empty string`);
  }
  return { name, url, branch: branch ?? "main" };
}

export function parseWatchConfig(text: string): WatchConfig {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (err) {
    fail(`invalid JSON (${(err as Error).message})`);
  }
  const repos = (json as { repos?: unknown } | null)?.repos;
  if (!Array.isArray(repos) || repos.length === 0) fail("repos must be a non-empty array");
  const parsed = repos.map(parseRepo);
  const seen = new Set<string>();
  for (const repo of parsed) {
    if (seen.has(repo.name)) fail(`duplicate repo name ${repo.name}`);
    seen.add(repo.name);
  }
  return { repos: parsed };
}

export function loadWatchConfig(path = "watch.json"): WatchConfig {
  return parseWatchConfig(readFileSync(path, "utf8"));
}

/** Load secrets from .env into process.env when the file exists. Never logs values. */
export function loadEnv(path = ".env"): void {
  if (existsSync(path)) process.loadEnvFile(path);
}
