import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RunLogger } from "../src/logger.ts";
import { runPass } from "../src/runner.ts";
import { StepStore } from "../src/step-store.ts";
import type { RepoConfig, StepHandlers } from "../src/types.ts";

const repos: RepoConfig[] = [
  { name: "one", url: "https://example.com/one.git", branch: "main" },
  { name: "two", url: "https://example.com/two.git", branch: "main" },
];

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "nw-run-"));
  return {
    dir,
    store: () => new StepStore(join(dir, "steps.json")),
    logger: () => new RunLogger(join(dir, "log.jsonl")),
    events: () =>
      readFileSync(join(dir, "log.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as Record<string, unknown>),
  };
}

function countingHandlers(calls: string[]): StepHandlers {
  const make = (stage: string): StepHandlers[string] => (ctx) => {
    calls.push(`${ctx.repo}:${stage}`);
    return { stage };
  };
  return { scout: make("scout"), fixer: make("fixer"), reporter: make("reporter") };
}

test("runs every repo and stage once and logs start and finish", async () => {
  const t = setup();
  const calls: string[] = [];
  const summary = await runPass({ repos, handlers: countingHandlers(calls), store: t.store(), logger: t.logger() });
  assert.deepEqual(summary, { done: 6, skipped: 0, failed: 0 });
  assert.deepEqual(calls, [
    "one:scout", "one:fixer", "one:reporter", "two:scout", "two:fixer", "two:reporter",
  ]);
  const events = t.events();
  assert.equal(events.filter((e) => e.event === "step_start").length, 6);
  assert.equal(events.filter((e) => e.event === "step_finish").length, 6);
  assert.ok(events.every((e) => typeof e.ts === "string" && !Number.isNaN(Date.parse(e.ts as string))));
});

test("a second pass over a finished store skips everything", async () => {
  const t = setup();
  await runPass({ repos, handlers: countingHandlers([]), store: t.store(), logger: t.logger() });
  const calls: string[] = [];
  const summary = await runPass({ repos, handlers: countingHandlers(calls), store: t.store(), logger: t.logger() });
  assert.deepEqual(calls, []);
  assert.deepEqual(summary, { done: 0, skipped: 6, failed: 0 });
});

test("a failed step is logged, blocks later stages of that repo only, and is retried on the next pass", async () => {
  const t = setup();
  let failOnce = true;
  const calls: string[] = [];
  const handlers = countingHandlers(calls);
  handlers.fixer = (ctx) => {
    calls.push(`${ctx.repo}:fixer`);
    if (ctx.repo === "one" && failOnce) throw new Error("tests broke");
    return { ok: true };
  };

  const first = await runPass({ repos, handlers, store: t.store(), logger: t.logger() });
  assert.deepEqual(first, { done: 4, skipped: 1, failed: 1 });
  const errors = t.events().filter((e) => e.event === "step_error");
  assert.equal(errors.length, 1);
  assert.equal(errors[0]?.error, "tests broke");
  assert.equal(await t.store().get({ repo: "one", stage: "reporter" }), undefined);

  failOnce = false;
  calls.length = 0;
  const second = await runPass({ repos, handlers, store: t.store(), logger: t.logger() });
  assert.deepEqual(calls, ["one:fixer", "one:reporter"]);
  assert.equal(second.failed, 0);
  assert.equal((await t.store().get({ repo: "one", stage: "fixer" }))?.attempts, 2);
});

test("later stages receive the results of earlier stages", async () => {
  const t = setup();
  let seen: unknown;
  await runPass({
    repos: [repos[0] as RepoConfig],
    handlers: {
      scout: () => ({ findings: 3 }),
      fixer: (ctx) => {
        seen = ctx.previous.scout;
        return null;
      },
    },
    stages: ["scout", "fixer"],
    store: t.store(),
    logger: t.logger(),
  });
  assert.deepEqual(seen, { findings: 3 });
});

test("a stage with no handler is skipped and logged", async () => {
  const t = setup();
  const summary = await runPass({
    repos: [repos[0] as RepoConfig],
    handlers: {},
    stages: ["scout"],
    store: t.store(),
    logger: t.logger(),
  });
  assert.deepEqual(summary, { done: 0, skipped: 1, failed: 0 });
  assert.equal(t.events()[0]?.reason, "no handler");
});

test("pull-the-plug: a process killed mid-step resumes and only redoes the unfinished step", async () => {
  const t = setup();
  const fixture = new URL("./fixtures/crash-worker.ts", import.meta.url).pathname;

  const killed = spawnSync(process.execPath, [fixture, t.dir], {
    env: { ...process.env, CRASH_AT: "one:fixer" },
  });
  assert.equal(killed.signal, "SIGKILL");
  const afterCrash = t.store();
  assert.equal(await afterCrash.isDone({ repo: "one", stage: "scout" }), true);
  assert.equal((await afterCrash.get({ repo: "one", stage: "fixer" }))?.status, "running");
  assert.equal(await afterCrash.get({ repo: "two", stage: "scout" }), undefined);

  const resumed = spawnSync(process.execPath, [fixture, t.dir], { env: { ...process.env, CRASH_AT: "" } });
  assert.equal(resumed.status, 0, resumed.stderr.toString());
  const finalStore = t.store();
  const finalSteps = await finalStore.list();
  assert.equal(finalSteps.length, 6);
  assert.ok(finalSteps.every((s) => s.status === "done"));
  assert.equal((await finalStore.get({ repo: "one", stage: "scout" }))?.attempts, 1);
  assert.equal((await finalStore.get({ repo: "one", stage: "fixer" }))?.attempts, 2);
  assert.equal((await finalStore.runs.list()).length, 6, "the crashed run is recovered, not submitted twice");

  const starts = t.events().filter((e) => e.event === "step_start" && e.repo === "one" && e.stage === "scout");
  assert.equal(starts.length, 1);
});
