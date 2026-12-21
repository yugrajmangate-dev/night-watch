import { existsSync } from "node:fs";
import { join } from "node:path";
import type { RepoConfig } from "../types.ts";
import { tail } from "./exec.ts";
import type { RunCommand } from "./exec.ts";

/** Hooks and signing belong to a person's commits; hooks installed by the repo's packages must not run here. */
const GIT_CONFIG = [
  "-c", "core.hooksPath=/dev/null",
  "-c", "commit.gpgSign=false",
  "-c", "user.name=Night Watch",
  "-c", "user.email=night-watch@localhost",
];

/** The throwaway branch in workspace/<repo> that collects the night's kept fixes, one commit each. */
export class FixBranch {
  readonly name: string;
  private readonly dir: string;
  private readonly run: RunCommand;
  private readonly repo: RepoConfig;

  constructor(opts: { repo: RepoConfig; dir: string; date: string; run: RunCommand }) {
    this.repo = opts.repo;
    this.dir = opts.dir;
    this.run = opts.run;
    this.name = `night-watch/${opts.date}`;
  }

  private async git(...args: string[]): Promise<string> {
    const result = await this.run("git", [...GIT_CONFIG, ...args], { cwd: this.dir, timeoutMs: 300_000 });
    if (result.code !== 0) throw new Error(`git ${args[0]} failed for ${this.repo.name}: ${tail(result, 400)}`);
    return result.stdout;
  }

  /** Start again from the watched branch, whatever an interrupted try left behind. Returns the base commit. */
  async start(): Promise<string> {
    // Without its own .git, git would walk up and act on the Night Watch repo itself.
    if (!existsSync(join(this.dir, ".git"))) throw new Error(`workspace/${this.repo.name} is not a git clone`);
    await this.git("checkout", "--force", this.repo.branch);
    await this.git("checkout", "--force", "-B", this.name);
    await this.discard();
    return (await this.git("rev-parse", "--short", "HEAD")).trim();
  }

  /** Stage the named files only, so nothing a test run writes can end up in a patch. */
  async stage(files: string[]): Promise<void> {
    await this.git("add", "--", ...files.filter((file) => existsSync(join(this.dir, file))));
    if ((await this.git("diff", "--cached", "--name-only")).trim() === "") throw new Error("the fix changed nothing");
  }

  /** Commit what is staged and return it as a patch for `git am`. */
  async commit(message: string): Promise<string> {
    await this.git("commit", "-m", message);
    const patch = await this.git("format-patch", "-1", "--stdout", "HEAD");
    await this.discard();
    return patch;
  }

  /** Drop everything that is not committed. Ignored files such as node_modules stay. */
  async discard(): Promise<void> {
    await this.git("reset", "--hard", "HEAD");
    await this.git("clean", "-fd");
  }

  async leave(): Promise<void> {
    await this.git("checkout", "--force", this.repo.branch);
  }

  /**
   * Push the branch and open a draft pull request. A branch that is already on GitHub is never overwritten:
   * it comes from an earlier try of the same night, or a person has worked on it since.
   */
  async openDraftPr(title: string, body: string): Promise<string> {
    const slug = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(this.repo.url)?.[1];
    if (!slug) throw new Error("draft pull requests need a github.com repo");
    const ref = `refs/heads/${this.name}`;
    if ((await this.git("ls-remote", "origin", ref)).trim() === "") await this.git("push", "origin", `HEAD:${ref}`);
    const open = await this.gh("pr", "list", "--repo", slug, "--head", this.name, "--json", "url", "--jq", ".[].url");
    if (open) return open.split("\n")[0] as string;
    const about = ["--head", this.name, "--base", this.repo.branch, "--title", title, "--body", body];
    return this.gh("pr", "create", "--draft", "--repo", slug, ...about);
  }

  private async gh(...args: string[]): Promise<string> {
    const result = await this.run("gh", args, { cwd: this.dir, timeoutMs: 120_000 });
    if (result.code !== 0) throw new Error(`gh pr ${args[1]} failed: ${tail(result, 300)}`);
    return result.stdout.trim();
  }
}
