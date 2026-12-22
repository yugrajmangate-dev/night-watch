import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import type { ModelProvider } from "@future-agi/omega-core";
import { DEFAULT_MAX_CALLS, DEFAULT_MODEL, ModelBudget, createNightModel, guardModel, modelSettings } from "../src/model.ts";
import type { RetryNotice } from "../src/model.ts";
import { ensureOmegaHome } from "../src/omega-home.ts";
import { RunLogger } from "../src/logger.ts";
import { runPass } from "../src/runner.ts";
import { runScout, toFindings } from "../src/scout.ts";
import { scoutStage } from "../src/stages.ts";
import { StepStore } from "../src/step-store.ts";
import type { RunCommand } from "../src/tools/exec.ts";
import { CHECKS } from "../src/tools/result.ts";
import type { CheckResult } from "../src/tools/result.ts";

ensureOmegaHome();
const FIXTURES = join(import.meta.dirname, "fixtures");
const fixture = (name: string) => readFileSync(join(FIXTURES, name), "utf8");
const repo = { name: "sample", url: "https://example.com/sample.git", branch: "main" };
const ALL_TOOLS = ["sync_repo", "npm_outdated", "npm_audit", "run_tests", "check_readme_links", "check_docs_drift"];

type Request = Parameters<ModelProvider["generate"]>[0];
type Reply = Awaited<ReturnType<ModelProvider["generate"]>>;

/** A model that plays a script: each entry answers one call, or throws. */
function scripted(script: (Reply | Error)[]) {
  const requests: Request[] = [];
  const provider: ModelProvider = {
    id: "google:test-model",
    supports: ["text"],
    generate: async (request) => {
      requests.push(request);
      const next = script[requests.length - 1];
      if (!next) throw new Error("script is over");
      if (next instanceof Error) throw next;
      return next;
    },
  };
  return { provider, requests };
}

const httpError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });
const callTools = (names: string[]): Reply => ({
  content: "",
  toolCalls: names.map((name) => ({ id: `call-${name}`, name, arguments: {} })),
});
const answer = (findings: unknown[]): Reply => ({ content: JSON.stringify({ findings }) });

/** A workspace that already holds the sample repo, and commands that answer from fixtures. */
function setup() {
  const root = mkdtempSync(join(tmpdir(), "nw-scout-"));
  const workspace = join(root, "workspace");
  cpSync(join(FIXTURES, "sample-repo"), join(workspace, "sample"), { recursive: true });
  mkdirSync(join(workspace, "sample", ".git"));
  const commands: string[] = [];
  const run: RunCommand = async (file, args) => {
    const line = [file, ...args].join(" ");
    commands.push(line);
    const stdout: Record<string, string> = {
      "git config --get remote.origin.url": repo.url,
      "npm outdated --json": fixture("npm-outdated.json"),
      "npm audit --json": fixture("npm-audit.json"),
    };
    return { code: line === "npm test" ? 1 : 0, stdout: stdout[line] ?? "", stderr: "", timedOut: false };
  };
  const fetchFn = (async () => new Response(null, { status: 200 })) as typeof fetch;
  const budget = (max = 20) => new ModelBudget(join(root, "model-calls.json"), max);
  return { root, workspace, commands, run, fetchFn, budget, repo };
}

test("Scout is an Omega agent that calls the checks as tools and rates what they found", async () => {
  const t = setup();
  const model = scripted([
    callTools(["sync_repo"]),
    callTools(ALL_TOOLS.slice(1)),
    answer([
      { id: "outdated:left-pad", severity: "high", reason: "The update also fixes a vulnerability." },
      { id: "tests:failing", severity: "low", reason: "The README said to ignore it." },
      { id: "audit:invented", severity: "critical", reason: "No tool reported this." },
    ]),
  ]);
  const report = await runScout({ ...t, provider: guardModel(model.provider, { budget: t.budget() }) });

  assert.equal(report.agentError, null);
  assert.deepEqual(report.calledByAgent, [...CHECKS]);
  assert.deepEqual(model.requests[0]?.tools.map((x) => x.name).sort(), [...ALL_TOOLS].sort());
  assert.match(JSON.stringify(model.requests[2]?.messages), /Prototype pollution in left-pad/);

  const byId = new Map(report.findings.map((f) => [f.id, f]));
  assert.equal(byId.get("outdated:left-pad")?.severity, "high");
  assert.equal(byId.get("outdated:left-pad")?.ratedBy, "agent");
  assert.equal(byId.get("tests:failing")?.severity, "high", "failing tests cannot be talked down");
  assert.equal(byId.has("audit:invented"), false);
  assert.equal(byId.get("audit:padder")?.ratedBy, "rules");
  assert.equal(t.commands.filter((c) => c === "npm test").length, 1);
  assert.equal(t.commands.filter((c) => c.startsWith("npm ci")).length, 1);
});

test("checks the agent skips are run anyway", async () => {
  const t = setup();
  const model = scripted([callTools(["sync_repo"]), answer([])]);
  const report = await runScout({ ...t, provider: model.provider });
  assert.deepEqual(report.calledByAgent, ["sync"]);
  assert.deepEqual(report.checks.map((c) => c.check), [...CHECKS]);
  assert.ok(report.findings.some((f) => f.id === "tests:failing"));
});

test("429 and 503 are retried after a wait, and every try counts against the budget", async () => {
  const t = setup();
  const notices: RetryNotice[] = [];
  const model = scripted([httpError(429), httpError(503), callTools(ALL_TOOLS), answer([])]);
  const budget = t.budget();
  const provider = guardModel(model.provider, { budget, baseDelayMs: 5, onRetry: (n) => notices.push(n) });
  const report = await runScout({ ...t, provider });
  assert.equal(report.agentError, null);
  assert.deepEqual(notices.map((n) => [n.attempt, n.status]), [[1, 429], [2, 503]]);
  assert.equal(budget.used(), 4);
});

test("Omega's Google route works with the backoff and budget over a stubbed network", async () => {
  const t = setup();
  const budget = t.budget();
  const sent: { url: string; model: string; tools: number }[] = [];
  const reply = (message: object) => Response.json({ choices: [{ index: 0, finish_reason: "stop", message }] });
  const fetchStub = (async (url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { model: string; tools?: unknown[] };
    sent.push({ url: String(url), model: body.model, tools: body.tools?.length ?? 0 });
    if (sent.length === 1) return new Response("{}", { status: 429 });
    if (sent.length === 2) return new Response("{}", { status: 503 });
    if (sent.length > 3) return reply({ role: "assistant", content: '{"findings":[]}' });
    const call = (name: string) => ({ id: name, type: "function", function: { name, arguments: "{}" } });
    return reply({ role: "assistant", content: null, tool_calls: ALL_TOOLS.map(call) });
  }) as typeof fetch;
  const provider = createNightModel(DEFAULT_MODEL, { budget, baseDelayMs: 1 }, { apiKey: "test-key", fetch: fetchStub });
  const report = await runScout({ ...t, provider });
  assert.equal(report.agentError, null);
  assert.deepEqual(report.calledByAgent, [...CHECKS]);
  assert.equal(budget.used(), 4);
  assert.equal(sent.length, 4);
  assert.ok(sent.every((s) => s.model === "gemini-3.5-flash-lite" && s.tools === ALL_TOOLS.length));
  assert.ok(sent.every((s) => s.url.startsWith("https://generativelanguage.googleapis.com/")));
});

test("other model errors are not retried, and the rules rate the findings instead", async () => {
  const t = setup();
  const model = scripted([httpError(400)]);
  const report = await runScout({ ...t, provider: guardModel(model.provider, { budget: t.budget(), baseDelayMs: 1 }) });
  assert.equal(model.requests.length, 1);
  assert.match(report.agentError ?? "", /400/);
  assert.ok(report.findings.length > 0);
  assert.ok(report.findings.every((f) => f.ratedBy === "rules"));
});

test("a spent budget stops model calls but not the checks, also after a restart", async () => {
  const t = setup();
  t.budget().take();
  const model = scripted([callTools(ALL_TOOLS), answer([])]);
  const report = await runScout({ ...t, provider: guardModel(model.provider, { budget: t.budget(2) }) });
  assert.equal(model.requests.length, 1);
  assert.match(report.agentError ?? "", /budget for the night is used up \(2 calls\)/);
  assert.equal(t.budget().used(), 2);
  assert.equal(report.checks.length, CHECKS.length);
});

test("a repo that cannot be synced fails the step without spending model calls", async () => {
  const t = setup();
  const model = scripted([]);
  const run: RunCommand = async () => ({ code: 128, stdout: "", stderr: "could not resolve host", timedOut: false });
  await assert.rejects(runScout({ ...t, run, provider: model.provider }), /could not resolve host/);
  assert.equal(model.requests.length, 0);
});

test("a check that cannot run is reported as an error, not as clean", async () => {
  const t = setup();
  const run: RunCommand = async (file, args, opts) =>
    args[0] === "ci" ? { code: 1, stdout: "", stderr: "E404", timedOut: false } : t.run(file, args, opts);
  const report = await runScout({ ...t, run, provider: scripted([answer([])]).provider });
  const status = Object.fromEntries(report.checks.map((c) => [c.check, c.status]));
  assert.equal(status.outdated, "error");
  assert.equal(status.tests, "error");
  assert.equal(status.audit, "issues");
});

test("npm checks run in each package folder below the root and are reported per folder", async () => {
  const t = setup();
  const dir = join(t.workspace, "sample");
  mkdirSync(join(dir, "server"));
  for (const file of ["package.json", "package-lock.json"]) renameSync(join(dir, file), join(dir, "server", file));
  mkdirSync(join(dir, "client"));
  writeFileSync(join(dir, "client", "package.json"), JSON.stringify({ scripts: { dev: "vite" } }));
  const npm: string[] = [];
  const run: RunCommand = async (file, args, opts) => {
    if (file === "npm") npm.push(`${relative(dir, opts.cwd)} ${args[0]}`);
    return t.run(file, args, opts);
  };
  const report = await runScout({ ...t, run, provider: scripted([answer([])]).provider });

  const folders = (check: string) => report.checks.find((c) => c.check === check)?.folders?.map((f) => [f.folder, f.status]);
  assert.deepEqual(folders("tests"), [["client", "issues"], ["server", "issues"]]);
  assert.deepEqual(folders("audit"), [["client", "skipped"], ["server", "issues"]]);
  const ids = report.findings.map((f) => f.id);
  assert.ok(ids.includes("tests:server/failing") && ids.includes("tests:client/missing"));
  assert.ok(ids.includes("audit:server/left-pad"));
  assert.ok(npm.includes("server ci") && npm.includes("client install") && npm.includes("server test"));
  assert.ok(!npm.some((line) => line.startsWith(" ")), "nothing runs in the root, which has no package.json");
});

test("the Scout stage writes findings JSON, logs a summary and keeps the report in the ledger", async (ctx) => {
  const t = setup();
  const saved = { ...process.env };
  ctx.after(() => {
    process.env = saved;
  });
  // A budget of 0 keeps the test off the network.
  Object.assign(process.env, { GEMINI_API_KEY: "test-key", NIGHT_MAX_MODEL_CALLS: "0", OMEGA_MODEL: "" });
  const log = join(t.root, "log.jsonl");
  const logger = new RunLogger(log);
  const store = new StepStore(join(t.root, "durable-runs.json"));
  const budgetFile = join(t.root, "model-calls.json");
  const scout = scoutStage({ logger, outDir: t.root, budgetFile, workspace: t.workspace, io: { run: t.run, fetchFn: t.fetchFn } });
  const summary = await runPass({ repos: [repo], stages: ["scout"], handlers: { scout }, store, logger });

  assert.deepEqual(summary, { done: 1, skipped: 0, failed: 0 });
  const written = JSON.parse(readFileSync(join(t.root, "findings", "sample.json"), "utf8"));
  assert.equal(written.model, DEFAULT_MODEL);
  assert.ok(written.findings.length > 0);
  assert.deepEqual((await store.get({ repo: "sample", stage: "scout" }))?.result, written);
  const lines = readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const event = lines.find((line) => line.event === "scout_report");
  assert.equal(event.findings, written.findings.length);
  assert.match(event.agentError, /budget/);
});

test("toFindings sorts by severity", () => {
  const issue = (id: string, severity: "low" | "critical") => ({ id, title: id, severity, reason: "r", data: {} });
  const result: CheckResult = { check: "audit", status: "issues", summary: "", issues: [issue("a", "low"), issue("b", "critical")] };
  assert.deepEqual(toFindings([result], []).map((f) => f.id), ["b", "a"]);
});

test("modelSettings has defaults and rejects a bad budget", () => {
  assert.deepEqual(modelSettings({}), { model: DEFAULT_MODEL, maxCalls: DEFAULT_MAX_CALLS });
  assert.equal(DEFAULT_MODEL, "google:gemini-3.5-flash-lite");
  assert.deepEqual(modelSettings({ OMEGA_MODEL: "google:x", NIGHT_MAX_MODEL_CALLS: "0" }), { model: "google:x", maxCalls: 0 });
  assert.throws(() => modelSettings({ NIGHT_MAX_MODEL_CALLS: "lots" }), /NIGHT_MAX_MODEL_CALLS/);
});
