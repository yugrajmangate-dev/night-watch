import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelProvider } from "@future-agi/omega-core";
import type { FixReport } from "../src/fixer.ts";
import { RunLogger } from "../src/logger.ts";
import type { Night, RepoNight } from "../src/night.ts";
import { ensureOmegaHome } from "../src/omega-home.ts";
import { renderHtml, renderMarkdown } from "../src/render.ts";
import { buildReport } from "../src/report.ts";
import { writeMorningReport, writeNote } from "../src/reporter.ts";
import { runPass } from "../src/runner.ts";
import type { Finding, ScoutReport } from "../src/scout.ts";
import { StepStore } from "../src/step-store.ts";
import type { Json } from "../src/types.ts";

ensureOmegaHome();
const finding = (check: Finding["check"], name: string, severity: Finding["severity"], data: Finding["data"] = {}): Finding => ({
  id: `${check}:${name}`, title: `${name} title`, severity, reason: `${name} reason`, data: { package: name, ...data }, check, ratedBy: "rules",
});

const scout: ScoutReport = {
  repo: "web",
  model: "m",
  agentError: null,
  calledByAgent: [],
  checks: [
    { check: "sync", status: "ok", summary: "pulled main at abc1234" },
    { check: "outdated", status: "issues", summary: "3 outdated packages" },
    { check: "audit", status: "issues", summary: "2 vulnerable packages" },
    { check: "tests", status: "ok", summary: "npm test passed" },
    { check: "links", status: "error", summary: "the network looks down" },
    { check: "docs_drift", status: "issues", summary: "1 mismatches" },
  ],
  findings: [
    finding("audit", "gone", "high", { fixAvailable: true }),
    finding("audit", "stays", "high", { fixAvailable: false }),
    finding("outdated", "good", "low"),
    finding("outdated", "bad", "low"),
    finding("outdated", "big", "medium"),
    finding("docs_drift", "<script>alert(1)</script> | x", "low"),
  ],
};

const fixer: FixReport = {
  repo: "web", model: "m", agentError: null, base: "abc1234", branch: "night-watch/d", blocked: null,
  fixes: [
    { id: "outdated:good", title: "good", status: "kept", detail: "good 1.0.0 → 1.1.0", patch: "patches/web/01-good.patch" },
    { id: "outdated:bad", title: "bad", status: "rejected", detail: "npm test fails with this change", patch: null },
  ],
  resolved: ["audit:gone"], auditError: null, pullRequest: null, pushError: null,
};

function night(repo: Partial<RepoNight> = {}, log: Night["log"] = []): Night {
  return { date: "2026-12-21", finished: true, log, repos: [{ repo: "web", scout, fixer, note: "Look at stays.", unfinished: [], ...repo }] };
}

const at = (time: string, event: string, more: object = {}) => ({ ts: `2026-12-21T${time}:00.000Z`, event, ...more }) as Night["log"][number];

test("the report separates fixed, open and failed, and has a three-line summary", () => {
  const page = buildReport(night());
  assert.equal(page.tldr.length, 3);
  assert.match(page.tldr[0]?.text ?? "", /1 repo, 4 of 5 checks ran\. Tests pass in: web/);
  assert.match(page.tldr[1]?.text ?? "", /1 change, .*nothing was pushed/);
  assert.deepEqual(page.fixed.map((r) => r.cells[1]), ["good 1.0.0 → 1.1.0"]);
  assert.deepEqual(page.human.map((r) => r.cells[0]), ["high", "medium", "low", "low"]);
  assert.match(page.human[0]?.cells[2] ?? "", /1 vulnerable package: stays/);
  assert.ok(page.human.some((r) => /Tried and undone: npm test fails/.test(r.cells[3] ?? "")));
  assert.ok(page.wrong.some((w) => /README links check could not run/.test(w)));
  assert.ok(page.wrong.some((w) => /tried and undone/.test(w)));
  const audit = page.repos[0]?.rows.find((r) => r.cells[0] === "Vulnerabilities");
  assert.deepEqual(audit?.cells.slice(2), ["1", "1"]);
});

test("both formats escape text that comes from a repo", () => {
  const page = buildReport(night({ note: "<img src=x> [a](http://x) | b" }));
  const html = renderHtml(page);
  const md = renderMarkdown(page);
  assert.doesNotMatch(html, /<script|<img/);
  assert.doesNotMatch(md, /<script|<img|\[a\]\(/);
  assert.match(md, /\\\| x title/);
  assert.match(html, /href="patches\/web\/01-good\.patch"/);
});

test("crashes and step errors in the log are admitted; a clean second pass is not called a crash", () => {
  const log = [
    at("20:00", "start"),
    at("20:05", "step_error", { repo: "web", stage: "scout", error: "no network" }),
    at("20:06", "pass_finish"),
    at("20:30", "start"),
    at("20:31", "heartbeat"),
    at("20:40", "start", { resumedDoneSteps: 2 }),
    at("20:50", "pass_finish"),
  ];
  const { wrong } = buildReport(night({}, log));
  assert.equal(wrong.filter((w) => /process stopped/.test(w)).length, 1);
  assert.ok(wrong.some((w) => /2 finished steps kept/.test(w)));
  assert.ok(wrong.some((w) => /scout failed .*no network.*A later try worked/.test(w)));
});

test("an npm check that ran in several package folders gets a row per folder", () => {
  const folders = [
    { folder: "client", status: "issues" as const, summary: "no test script in package.json" },
    { folder: "server", status: "ok" as const, summary: "npm test passed" },
  ];
  const checks = scout.checks.map((c) => (c.check === "tests" ? { ...c, status: "issues" as const, folders } : c));
  const missing = { ...finding("tests", "missing", "medium"), id: "tests:client/missing", data: { folder: "client" } };
  const page = buildReport(night({ scout: { ...scout, checks, findings: [...scout.findings, missing] } }));
  const rows = page.repos[0]?.rows.filter((r) => r.cells[0]?.startsWith("Tests")) ?? [];
  assert.deepEqual(rows.map((r) => [r.cells[0], r.cells[3], r.tone]), [
    ["Tests (client)", "1", "warn"],
    ["Tests (server)", "–", "good"],
  ]);
});

test("the report says what changed between the first and the last pass of the night", () => {
  const later: ScoutReport = {
    ...scout,
    checks: scout.checks.map((c) => (c.check === "sync" ? { ...c, summary: "pulled main at def5678" } : c)),
    findings: [...scout.findings.filter((f) => f.id !== "outdated:big"), finding("audit", "fresh", "critical")],
  };
  const repo = (s: ScoutReport): RepoNight => ({ repo: "web", scout: s, fixer, unfinished: [] });
  const passes = [
    { n: 1, startedAt: "2026-12-21T20:00:00.000Z", finishedAt: "2026-12-21T20:05:00.000Z", repos: [repo(scout)] },
    { n: 2, startedAt: "2026-12-21T20:30:00.000Z", finishedAt: "2026-12-21T20:34:00.000Z", repos: [repo(later)] },
  ];
  const page = buildReport({ ...night(), passes });
  assert.match(page.passes[0] ?? "", /^2 passes from .* to .*; 2 finished\.$/);
  assert.match(page.passes[1] ?? "", /^web, pass 1 to pass 2: new commits \(abc1234 → def5678\); 1 new finding: fresh title; 1 finding gone: big title\.$/);
  assert.match(renderMarkdown(page), /## Across the night\n\n- 2 passes/);
  const same = buildReport({ ...night(), passes: passes.map((p) => ({ ...p, repos: [repo(scout)] })) });
  assert.match(same.passes[1] ?? "", /pass 1 to pass 2: no change\./);
  assert.deepEqual(buildReport(night()).passes, []);
});

function model(note: string): ModelProvider {
  return { id: "google:test-model", supports: ["text"], generate: async () => ({ content: JSON.stringify({ note }) }) };
}

test("the agent's note is used unless it has numbers the facts do not have", async () => {
  const repo = night().repos[0] as RepoNight;
  assert.deepEqual(await writeNote(repo, model("Look at stays first.")), { note: "Look at stays first.", agentError: null });
  const invented = await writeNote(repo, model("All 9000 tests pass."));
  assert.match(invented.agentError ?? "", /9000/);
  assert.equal(invented.note, "1 fix ready, 4 findings open. 1 check did not run.");
});

test("a skipped check reaches the agent as a limit of Night Watch, not a fault of the repo", async () => {
  const checks: ScoutReport["checks"] = [{ check: "tests", status: "skipped", summary: "no package.json" }];
  let prompt = "";
  const provider: ModelProvider = {
    ...model(""),
    generate: async (request) => {
      prompt = JSON.stringify(request.messages);
      return { content: '{"note":"Tests are unknown."}' };
    },
  };
  await writeNote({ repo: "web", scout: { ...scout, checks }, unfinished: [] }, provider);
  assert.match(prompt, /nightWatchCouldNotCheck.*no package\.json in the repo or the two folder levels below it/s);

  prompt = "";
  const nothing = await writeNote({ repo: "web", scout: { ...scout, checks, findings: [] }, unfinished: [] }, provider);
  assert.equal(nothing.note, "No problems in what could be checked, but 1 check did not run.");
  assert.equal(prompt, "", "with nothing to report no model call is spent");
});

test("a repo that failed still appears in the written report", async () => {
  const outDir = mkdtempSync(join(tmpdir(), "nw-report-"));
  const logger = new RunLogger(join(outDir, "log.jsonl"));
  const store = new StepStore(join(outDir, "steps.json"));
  const repos = ["web", "broken"].map((name) => ({ name, url: `https://example.com/${name}.git`, branch: "main" }));
  await runPass({
    repos,
    store,
    logger,
    handlers: {
      scout: ({ repo }) => {
        if (repo === "broken") throw new Error("git clone failed");
        return scout as unknown as Json;
      },
      fixer: () => fixer as unknown as Json,
      reporter: () => ({ note: "Fine.", agentError: null }),
    },
  });
  await writeMorningReport({ date: "2026-12-21", repos: ["web", "broken"], passes: [{ n: 1, store }], outDir, allowPush: false }, true);
  const md = readFileSync(join(outDir, "morning-report.md"), "utf8");
  assert.match(md, /### broken\n\nNot checked tonight/);
  assert.match(md, /broken: scout failed at .*git clone failed.*did not recover/);
  assert.match(readFileSync(join(outDir, "morning-report.html"), "utf8"), /git clone failed/);
});
