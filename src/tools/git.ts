import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { RepoConfig } from "../types.ts";
import { tail } from "./exec.ts";
import type { RunCommand } from "./exec.ts";
import { checked } from "./result.ts";
import type { CheckResult } from "./result.ts";

export function repoDir(workspace: string, name: string): string {
  if (!/^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(name)) throw new Error(`unsafe repo name ${JSON.stringify(name)}`);
  return resolve(workspace, name);
}

/**
 * Bring workspace/<repo> to the latest commit of its branch: clone it the first time, pull after that.
 * The workspace copy is disposable, so tracked changes left by an interrupted fix are dropped. Throws when
 * the repo cannot be synced, because every other check would then look at stale code.
 */
export async function syncRepo(repo: RepoConfig, workspace: string, run: RunCommand): Promise<CheckResult> {
  const dir = repoDir(workspace, repo.name);
  if (repo.branch.startsWith("-")) throw new Error(`unsafe branch name ${repo.branch}`);
  mkdirSync(workspace, { recursive: true });

  async function git(cwd: string, ...args: string[]): Promise<string> {
    const result = await run("git", args, { cwd, timeoutMs: 300_000 });
    if (result.code !== 0) throw new Error(`git ${args[0]} failed for ${repo.name}: ${tail(result, 400)}`);
    return result.stdout.trim();
  }

  // Without its own .git, git would walk up and act on the Night Watch repo itself.
  const fresh = !existsSync(join(dir, ".git"));
  if (fresh) {
    await git(workspace, "clone", "--branch", repo.branch, "--", repo.url, dir);
  } else {
    const origin = await git(dir, "config", "--get", "remote.origin.url");
    if (origin !== repo.url) throw new Error(`workspace/${repo.name} has origin ${origin}, expected ${repo.url}`);
    await git(dir, "checkout", "--force", repo.branch);
    await git(dir, "pull", "--ff-only", "origin", repo.branch);
  }
  const commit = await git(dir, "rev-parse", "--short", "HEAD");
  return checked("sync", [], `${fresh ? "cloned" : "pulled"} ${repo.branch} at ${commit}`);
}
