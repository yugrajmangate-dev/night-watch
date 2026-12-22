import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelProvider } from "@future-agi/omega-core";
import { pushAllowed, runFixer } from "../src/fixer.ts";
import type { FixerOptions } from "../src/fixer.ts";
import { ensureOmegaHome } from "../src/omega-home.ts";
import type { Finding, ScoutReport } from "../src/scout.ts";
import { runCommand } from "../src/tools/exec.ts";
import type { CommandResult, RunCommand } from "../src/tools/exec.ts";
import { safeTarget } from "../src/tools/fix.ts";
import { checkDocsDrift } from "../src/tools/readme.ts";

ensureOmegaHome();
const DATE = "2026-12-21";
const README = `# Demo

See [guide](https://docs.demo.dev/old) and [more](https://docs.demo.dev/old/deep).

\`\`\`sh
API_URL=x npm run type-check
\`\`\`
`;

function bump(name: string, current: string, latest: string, wanted = latest): Finding {
  const data = { package: name, current, wanted, latest, update: "" };
  return { id: `outdated:${name}`, title: `${name} can go to ${latest}`, severity: "low", reason: "r", data, check: "outdated", ratedBy: "rules" };
}

const deadLink: Finding = {
  id: "links:https://docs.demo.dev/old",
  title: "Dead README link",
  severity: "low",
  reason: "HTTP 404",
  data: { url: "https://docs.demo.dev/old", detail: "HTTP 404" },
  check: "links",
  ratedBy: "rules",
};

type Reply = Awaited<ReturnType<ModelProvider["generate"]>>;
const fixCalls = (...args: { id: string; replacement?: string }[]): Reply => ({
  content: "",
  toolCalls: args.map((a, i) => ({ id: `c${i}`, name: "try_fix", arguments: a })),
});

function scripted(...script: Reply[]) {
  let calls = 0;
  const provider: ModelProvider = {
    id: "google:test-model",
    supports: ["text"],
    generate: async () => {
      const next = script[calls++];
      if (!next) throw new Error("model is down");
      return next;
    },
  };
  return { provider, calls: () => calls };
}

/** A real git clone in a temporary workspace, with npm and gh played by a function. */
function setup(opts: { badPackage?: string; testsFail?: boolean; url?: string; folder?: string } = {}) {
  const root = mkdtempSync(join(tmpdir(), "nw-fix-"));
  const dir = join(root, "workspace", "demo");
  const pkgDir = join(dir, opts.folder ?? ".");
  mkdirSync(pkgDir, { recursive: true });
  const pkg = {
    name: "demo",
    scripts: { test: "check", typecheck: "tsc" },
    dependencies: { good: "^1.0.0", bad: "~2.0.0", major: "^1.0.0" },
  };
  writeFileSync(join(pkgDir, "package.json"), `${JSON.stringify(pkg, null, 2)}\n`);
  writeFileSync(join(dir, "README.md"), README);
  writeFileSync(join(dir, ".env.example"), "# Which mode\nAPP_MODE=\n");
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-qm", "one");

  const commands: string[] = [];
  const ok = (more: Partial<CommandResult> = {}): CommandResult => ({ code: 0, stdout: "", stderr: "", timedOut: false, ...more });
  const readPkg = () => JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
  const run: RunCommand = async (file, args, o) => {
    if (file === "git" && !args.includes("push") && !args.includes("ls-remote")) return runCommand(file, args, o);
    commands.push([file, ...args].join(" "));
    if (file === "npm" && o.cwd !== pkgDir) return ok({ code: 1, stderr: `npm ran in ${o.cwd}, not in the package folder` });
    if (file === "gh") return ok({ stdout: args[1] === "create" ? "https://github.com/me/demo/pull/7\n" : "" });
    if (args[0] === "test") {
      writeFileSync(join(dir, "coverage.txt"), "written by the tests");
      const broken = opts.testsFail || (opts.badPackage && readPkg().dependencies[opts.badPackage] !== "~2.0.0");
      return ok(broken ? { code: 1, stdout: "1 test failed" } : {});
    }
    const spec = /^(.+)@(\d.*)$/.exec(args[1] ?? "");
    if (args[0] === "install" && spec) {
      const next = readPkg();
      const prefix = args.find((a) => a.startsWith("--save-prefix="))?.split("=")[1] ?? "";
      next.dependencies[spec[1] as string] = prefix + spec[2];
      writeFileSync(join(pkgDir, "package.json"), `${JSON.stringify(next, null, 2)}\n`);
    }
    return ok();
  };
  const fetchFn = (async (url: string) => new Response(null, { status: url.endsWith("/new") ? 200 : 404 })) as unknown as typeof fetch;
  const scout = (findings: Finding[]): ScoutReport => ({ repo: "demo", model: "m", agentError: null, calledByAgent: [], checks: [], findings });
  const options = (findings: Finding[], provider: ModelProvider, more: Partial<FixerOptions> = {}): FixerOptions => ({
    repo: { name: "demo", url: opts.url ?? "https://github.com/me/demo.git", branch: "main" },
    scout: scout(findings),
    workspace: join(root, "workspace"),
    outDir: join(root, "out"),
    date: DATE,
    allowPush: false,
    provider,
    run,
    fetchFn,
    ...more,
  });
  return { root, dir, git, commands, options };
}

const statuses = (report: { fixes: { id: string; status: string }[] }) => Object.fromEntries(report.fixes.map((f) => [f.id, f.status]));

test("keeps a bump that passes the tests, undoes one that breaks them, and leaves majors alone", async () => {
  const t = setup({ badPackage: "bad" });
  const model = scripted(fixCalls({ id: "outdated:bad" }, { id: "outdated:good" }, { id: "outdated:major" }), { content: "done" });
  const findings = [bump("good", "1.0.0", "1.2.0"), bump("bad", "2.0.0", "2.0.1"), bump("major", "1.0.0", "2.0.0")];
  const report = await runFixer(t.options(findings, model.provider));

  assert.equal(report.agentError, null);
  assert.deepEqual(statuses(report), { "outdated:bad": "rejected", "outdated:good": "kept" });
  assert.match(report.fixes.find((f) => f.status === "rejected")?.detail ?? "", /npm test fails/);

  const patches = join(t.root, "out", "patches", "demo");
  assert.deepEqual(readdirSync(patches), ["01-outdated-good.patch"]);
  const patch = readFileSync(join(patches, "01-outdated-good.patch"), "utf8");
  assert.match(patch, /\+ {4}"good": "\^1\.2\.0"/);
  assert.doesNotMatch(patch, /2\.0\.1|coverage/);

  assert.equal(t.git("branch", "--show-current").trim(), "main");
  assert.equal(t.git("status", "--porcelain"), "");
  t.git("am", join(patches, "01-outdated-good.patch"));
  assert.ok(!t.commands.some((c) => c.includes("push") || c.startsWith("gh")), "nothing leaves the machine by default");
});

test("a dependency in a package folder below the root is bumped and tested in that folder", async () => {
  const t = setup({ folder: "server" });
  const finding = bump("good", "1.0.0", "1.2.0");
  const inServer: Finding = { ...finding, id: "outdated:server/good", data: { ...finding.data, folder: "server" } };
  const report = await runFixer(t.options([inServer], scripted().provider));
  assert.deepEqual(statuses(report), { "outdated:server/good": "kept" });
  assert.equal(report.fixes[0]?.detail, "server: good 1.0.0 → 1.2.0");
  const patch = readFileSync(join(t.root, "out", report.fixes[0]?.patch ?? ""), "utf8");
  assert.match(patch, /server\/package\.json/);
  assert.ok(t.commands.includes("npm test"));
});

test("README and link fixes: bad replacements are refused, checked ones are kept", async () => {
  const t = setup();
  const drift = checkDocsDrift(t.dir).issues.map((issue): Finding => ({ ...issue, check: "docs_drift", ratedBy: "rules" }));
  assert.equal(drift.length, 3);
  const id = deadLink.id;
  const model = scripted(
    fixCalls({ id, replacement: "https://evil.example.dev/new" }),
    fixCalls({ id, replacement: "https://docs.demo.dev/missing" }),
    fixCalls({ id, replacement: "https://docs.demo.dev/new" }),
    { content: "done" },
  );
  const report = await runFixer(t.options([deadLink, ...drift], model.provider));
  assert.ok(report.fixes.length === 4 && report.fixes.every((f) => f.status === "kept"), JSON.stringify(report.fixes));

  t.git("checkout", "-q", `night-watch/${DATE}`);
  const readme = readFileSync(join(t.dir, "README.md"), "utf8");
  assert.match(readme, /\(https:\/\/docs\.demo\.dev\/new\)/);
  assert.match(readme, /docs\.demo\.dev\/old\/deep/, "a longer URL is not touched");
  assert.match(readme, /npm run typecheck/);
  assert.match(readme, /## Environment variables\n\n- `APP_MODE`/);
  assert.match(readFileSync(join(t.dir, ".env.example"), "utf8"), /^API_URL=$/m);
  assert.deepEqual(checkDocsDrift(t.dir).issues, []);
});

test("a dead link without a clear replacement is left for a person", async () => {
  const t = setup();
  const report = await runFixer(t.options([deadLink], scripted({ content: "done" }).provider));
  assert.deepEqual(statuses(report), { [deadLink.id]: "left" });
});

test("without passing tests nothing is tried and no model call is spent", async () => {
  const t = setup({ testsFail: true });
  const model = scripted();
  const report = await runFixer(t.options([bump("good", "1.0.0", "1.2.0")], model.provider));
  assert.match(report.blocked ?? "", /no passing tests/);
  assert.deepEqual(statuses(report), { "outdated:good": "left" });
  assert.equal(model.calls(), 0);
  assert.equal(existsSync(join(t.root, "out", "patches", "demo")), false);
});

test("when the model is down the fixes are still tried, and a repeated run starts clean", async () => {
  const t = setup();
  const findings = [bump("good", "1.0.0", "1.2.0")];
  for (let i = 0; i < 2; i++) {
    writeFileSync(join(t.dir, "package.json"), "half-written by a killed fix");
    const report = await runFixer(t.options(findings, scripted().provider));
    assert.match(report.agentError ?? "", /model is down/);
    assert.deepEqual(statuses(report), { "outdated:good": "kept" });
  }
  assert.equal(readdirSync(join(t.root, "out", "patches", "demo")).length, 1);
});

test("ALLOW_PUSH=true pushes only the night-watch branch and opens a draft PR", async () => {
  assert.deepEqual([undefined, "", "false", "1", "TRUE", "true"].map((v) => pushAllowed({ ALLOW_PUSH: v })), [false, false, false, false, false, true]);
  const t = setup();
  const findings = [bump("good", "1.0.0", "1.2.0")];
  const report = await runFixer(t.options(findings, scripted().provider, { allowPush: true }));
  assert.equal(report.pullRequest, "https://github.com/me/demo/pull/7");
  const pushes = t.commands.filter((c) => c.includes(" push "));
  assert.equal(pushes.length, 1);
  assert.match(pushes[0] ?? "", new RegExp(`push origin HEAD:refs/heads/night-watch/${DATE}$`));
  assert.ok(t.commands.some((c) => c.startsWith("gh pr create --draft ")));

  const elsewhere = setup({ url: "https://gitlab.com/me/demo.git" });
  const failed = await runFixer(elsewhere.options(findings, scripted().provider, { allowPush: true }));
  assert.match(failed.pushError ?? "", /github\.com/);
  assert.deepEqual(statuses(failed), { "outdated:good": "kept" });
});

test("safeTarget allows patch and minor updates to stable versions only", () => {
  const target = (current: string, latest: string, wanted = latest) => safeTarget({ current, latest, wanted });
  assert.equal(target("1.2.3", "1.3.0"), "1.3.0");
  assert.equal(target("1.2.3", "2.0.0", "1.9.0"), "1.9.0", "the newest release below a major");
  assert.equal(target("1.2.3", "2.0.0", "1.2.3"), undefined);
  assert.equal(target("0.2.3", "0.3.0"), undefined);
  assert.equal(target("0.2.3", "0.2.4"), "0.2.4");
  assert.equal(target("1.2.3", "1.3.0-beta.1"), undefined);
  assert.equal(target("1.3.0", "1.2.0"), undefined, "never a downgrade");
});
