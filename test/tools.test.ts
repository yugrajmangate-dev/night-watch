import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { childEnv, runCommand } from "../src/tools/exec.ts";
import type { CommandResult, RunCommand } from "../src/tools/exec.ts";
import { repoDir, syncRepo } from "../src/tools/git.ts";
import { checkAudit, checkOutdated, checkTests, packageFolders, updateType } from "../src/tools/npm.ts";
import { checked, combine, inFolder, notRun } from "../src/tools/result.ts";
import { checkDocsDrift, checkLinks, extractLinks, readmeEnvVars } from "../src/tools/readme.ts";

const FIXTURES = join(import.meta.dirname, "fixtures");
const SAMPLE = join(FIXTURES, "sample-repo");
const fixture = (name: string) => readFileSync(join(FIXTURES, name), "utf8");
const tmp = () => mkdtempSync(join(tmpdir(), "nw-tools-"));

function fakeRun(result: Partial<CommandResult>, calls: string[] = []): RunCommand {
  return async (file, args) => {
    calls.push([file, ...args].join(" "));
    return { code: 0, stdout: "", stderr: "", timedOut: false, ...result };
  };
}

function copySample(): string {
  const dir = tmp();
  cpSync(SAMPLE, dir, { recursive: true });
  return dir;
}

// exec

test("runCommand passes arguments literally, never through a shell", async () => {
  const result = await runCommand(process.execPath, ["-p", "process.argv[1]", "$(echo hi); ls"], { cwd: tmp() });
  assert.equal(result.stdout.trim(), "$(echo hi); ls");
});

test("runCommand kills a command that runs too long", async () => {
  const args = ["-e", "setInterval(() => {}, 1000)"];
  const result = await runCommand(process.execPath, args, { cwd: tmp(), timeoutMs: 200 });
  assert.equal(result.timedOut, true);
  assert.equal(result.code, null);
});

test("childEnv keeps secrets away from the watched repo", () => {
  const env = childEnv({ PATH: "/bin", GEMINI_API_KEY: "secret", NODE_OPTIONS: "--inspect" });
  assert.deepEqual(env, { PATH: "/bin", CI: "1", GIT_TERMINAL_PROMPT: "0" });
});

// git

test("syncRepo clones, then pulls new commits and drops leftover edits", async () => {
  const origin = copySample();
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: origin, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-qm", "one");
  const workspace = join(tmp(), "workspace");
  const repo = { name: "sample", url: origin, branch: "main" };

  assert.match((await syncRepo(repo, workspace, runCommand)).summary, /^cloned main at /);

  appendFileSync(join(origin, "README.md"), "\nsecond commit\n");
  git("commit", "-qam", "two");
  writeFileSync(join(workspace, "sample", "README.md"), "left over from a killed fix");
  assert.match((await syncRepo(repo, workspace, runCommand)).summary, /^pulled main at /);
  assert.match(readFileSync(join(workspace, "sample", "README.md"), "utf8"), /second commit/);

  await assert.rejects(syncRepo({ ...repo, url: "https://example.com/other.git" }, workspace, runCommand), /has origin/);
  await assert.rejects(syncRepo({ ...repo, name: "gone", url: join(origin, "nope") }, workspace, runCommand), /clone failed/);
});

test("repo folders cannot leave the workspace", async () => {
  for (const name of ["..", ".", ".git", "a/b", ""]) assert.throws(() => repoDir("/w", name), /unsafe/);
  assert.equal(repoDir("/w", "my.repo"), "/w/my.repo");
  const repo = { name: "a", url: "https://example.com/a.git", branch: "--upload-pack=x" };
  await assert.rejects(syncRepo(repo, tmp(), fakeRun({})), /unsafe branch/);
});

// npm outdated and audit

test("checkOutdated reads npm's JSON even though npm exits 1", async () => {
  const calls: string[] = [];
  const result = await checkOutdated(SAMPLE, fakeRun({ code: 1, stdout: fixture("npm-outdated.json") }, calls));
  assert.deepEqual(calls, ["npm outdated --json"]);
  assert.equal(result.status, "issues");
  assert.deepEqual(
    result.issues.map((i) => [i.id, i.severity, i.data.update]),
    [
      ["outdated:left-pad", "low", "patch"],
      ["outdated:express", "medium", "major"],
      ["outdated:missing-dep", "low", "unknown"],
    ],
  );
});

test("npm checks: nothing to report, npm errors, and non-JSON output are told apart", async () => {
  assert.equal((await checkOutdated(SAMPLE, fakeRun({ stdout: "" }))).status, "ok");
  const npmError = JSON.stringify({ error: { code: "ENOTFOUND", summary: "registry unreachable" } });
  await assert.rejects(checkAudit(SAMPLE, fakeRun({ code: 1, stdout: npmError })), /ENOTFOUND registry unreachable/);
  await assert.rejects(checkOutdated(SAMPLE, fakeRun({ code: 1, stderr: "npm crashed" })), /no JSON.*npm crashed/s);
  assert.equal((await checkOutdated(tmp(), fakeRun({}))).status, "skipped");
  assert.equal((await checkAudit(tmp(), fakeRun({}))).status, "skipped");
});

test("checkAudit maps severities, advisories and fixes", async () => {
  const calls: string[] = [];
  const result = await checkAudit(SAMPLE, fakeRun({ code: 1, stdout: fixture("npm-audit.json") }, calls));
  assert.deepEqual(calls, ["npm audit --json"]);
  const [direct, transitive] = result.issues;
  assert.equal(direct?.severity, "high");
  assert.equal(direct?.reason, "Prototype pollution in left-pad");
  assert.deepEqual(direct?.data.fix, { package: "left-pad", version: "1.3.1", major: false });
  assert.equal(transitive?.severity, "medium");
  assert.match(transitive?.reason ?? "", /left-pad/);
  assert.equal(transitive?.data.fix, null);
  assert.equal(transitive?.data.fixAvailable, true);
});

test("packageFolders finds package.json up to two levels down, skipping node_modules and hidden folders", () => {
  const dir = tmp();
  for (const folder of ["server", "client", "packages/ui", "packages/ui/deep/x", "node_modules/x", ".cache", "docs"]) {
    mkdirSync(join(dir, folder), { recursive: true });
    if (folder !== "docs") writeFileSync(join(dir, folder, "package.json"), "{}");
  }
  assert.deepEqual(packageFolders(dir), ["client", "packages/ui", "server"]);
  writeFileSync(join(dir, "package.json"), "{}");
  assert.deepEqual(packageFolders(dir)[0], ".");
  assert.deepEqual(packageFolders(tmp()), ["."], "with none, the root is checked and says so");
});

test("results of several folders are combined, with ids and titles that name the folder", () => {
  const issue = { id: "outdated:express", title: "express can go to 5", severity: "medium" as const, reason: "r", data: {} };
  const server = inFolder(checked("outdated", [issue], "1 outdated packages"), "server");
  assert.equal(server.issues[0]?.id, "outdated:server/express");
  assert.equal(server.issues[0]?.data.folder, "server");
  assert.equal(inFolder(server, "."), server);
  const client = notRun("outdated", "error", "npm ci failed");
  const both = combine("outdated", [{ folder: "client", result: client }, { folder: "server", result: server }]);
  assert.equal(both.status, "issues");
  assert.equal(both.summary, "client: npm ci failed; server: 1 outdated packages");
  assert.deepEqual(both.folders?.map((f) => f.status), ["error", "issues"]);
  const root = checked("outdated", [], "0 outdated packages");
  assert.equal(combine("outdated", [{ folder: ".", result: root }]), root);
});

test("updateType compares versions", () => {
  assert.equal(updateType("1.2.3", "2.0.0"), "major");
  assert.equal(updateType("1.2.3", "1.3.0"), "minor");
  assert.equal(updateType("1.2.3", "1.2.4"), "patch");
  assert.equal(updateType(undefined, "1.2.4"), "unknown");
});

// test command

test("checkTests runs the repo's real test command", async () => {
  const dir = copySample();
  assert.equal((await checkTests(dir, runCommand)).status, "ok");
  writeFileSync(join(dir, "check.js"), 'console.log("2 tests failed"); process.exit(3);');
  const failing = await checkTests(dir, runCommand);
  assert.equal(failing.issues[0]?.id, "tests:failing");
  assert.equal(failing.issues[0]?.severity, "high");
  assert.match(String(failing.issues[0]?.data.output), /2 tests failed/);
});

test("checkTests reports a timeout, a missing script and npm's placeholder script", async () => {
  const timedOut = await checkTests(SAMPLE, fakeRun({ code: null, timedOut: true }), 5_000);
  assert.equal(timedOut.issues[0]?.title, "npm test did not finish in 5 s");
  const dir = tmp();
  assert.equal((await checkTests(dir, fakeRun({}))).status, "skipped");
  for (const scripts of [{}, { test: 'echo "Error: no test specified" && exit 1' }]) {
    writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts }));
    assert.equal((await checkTests(dir, fakeRun({}))).issues[0]?.id, "tests:missing");
  }
});

// README links

test("extractLinks finds public links once and ignores code, local and placeholder hosts", () => {
  assert.deepEqual(extractLinks(fixture("sample-repo/README.md")), [
    "https://docs.sample.dev/guide",
    "https://docs.sample.dev/gone",
    "https://en.wikipedia.org/wiki/Watch_(disambiguation)",
    "https://blocked.sample.dev/",
    "https://slow.sample.dev/",
    "https://no-such-host.sample.dev/",
  ]);
});

test("checkLinks sends HEAD with a timeout and calls only proven-gone links dead", async () => {
  const seen: RequestInit[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    seen.push(init);
    if (url.includes("no-such-host")) throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
    if (url.includes("slow")) throw new DOMException("timed out", "TimeoutError");
    const status = url.includes("gone") ? 404 : url.includes("blocked") ? 403 : 200;
    return new Response(null, { status });
  }) as typeof fetch;
  const result = await checkLinks(SAMPLE, fetchFn);
  assert.ok(seen.every((init) => init.method === "HEAD" && init.signal instanceof AbortSignal));
  assert.deepEqual(result.issues.map((i) => i.id), [
    "links:https://docs.sample.dev/gone",
    "links:https://no-such-host.sample.dev/",
  ]);
  assert.equal(result.summary, "6 links checked: 2 alive, 2 dead, 2 unclear");
});

test("checkLinks blames the network, not the README, when nothing answers", async () => {
  const down = (async () => {
    throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
  }) as typeof fetch;
  const result = await checkLinks(SAMPLE, down);
  assert.equal(result.status, "error");
  assert.deepEqual(result.issues, []);
  assert.equal((await checkLinks(tmp(), down)).status, "skipped");
});

// docs drift

test("checkDocsDrift compares README scripts and env vars with the repo", () => {
  assert.deepEqual(checkDocsDrift(SAMPLE).issues.map((i) => i.id), [
    "docs_drift:script_missing:deploy",
    "docs_drift:env_missing:SAMPLE_TOKEN",
    "docs_drift:env_undocumented:SAMPLE_UNUSED",
  ]);
});

test("file names in the README are not env vars", () => {
  const readme = [
    "Listed under known issues in `docs/PROJECT_STATUS.md`. See [status](docs/PROJECT_STATUS.md) and `VIDEO_SCRIPT.md`.",
    "Set it up as `docs/SETUP_GUIDE.md` says; the environment is in `config/PROD_ENV`.",
    "The parser stops at `MAX_DEPTH`.",
    "```sh",
    "cat docs/PROJECT_STATUS.md ./BUILD_NOTES",
    "open docs/?q=A_B docs/OLD_NAME=1",
    "```",
    "| File | Purpose |",
    "|---|---|",
    "| `RELEASE_NOTES` | changes |",
  ].join("\n");
  assert.deepEqual(readmeEnvVars(readme), []);
});

test("env vars are found where the README uses them as such", () => {
  const readme = [
    "```sh",
    "API_TOKEN=x npm start",
    "export DB_URL=y",
    'curl "$BASE_URL/x" ${AUTH_HEADER}',
    "```",
    "Read with `process.env.LOG_LEVEL` or `process.env[\"LOG_FILE\"]`. Set `SECRET_KEY` first.",
    "",
    "| Variable | Meaning |",
    "|---|---|",
    "| `CACHE_DIR` | where |",
    "| MAX_JOBS | how many |",
  ].join("\n");
  const names = ["API_TOKEN", "AUTH_HEADER", "BASE_URL", "CACHE_DIR", "DB_URL", "LOG_FILE", "LOG_LEVEL", "MAX_JOBS", "SECRET_KEY"];
  assert.deepEqual(readmeEnvVars(readme).sort(), names);
});

test("checkDocsDrift works without .env.example, package.json or README", () => {
  const dir = copySample();
  rmSync(join(dir, ".env.example"));
  rmSync(join(dir, "package.json"));
  const result = checkDocsDrift(dir);
  assert.deepEqual(result.issues.map((i) => i.data.kind), ["env_missing", "env_missing"]);
  assert.match(result.issues[0]?.title ?? "", /there is no \.env\.example/);
  rmSync(join(dir, "README.md"));
  assert.equal(checkDocsDrift(dir).status, "skipped");
});
