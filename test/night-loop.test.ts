import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RunLogger } from "../src/logger.ts";
import { NightFile, nextClock, nextStep, nightSettings, openNight, passId, runNight } from "../src/night-loop.ts";
import type { NightState } from "../src/night-loop.ts";
import { runPass } from "../src/runner.ts";
import { StepStore } from "../src/step-store.ts";
import type { RepoConfig, StepHandlers } from "../src/types.ts";

const MIN = 60_000;
const repos: RepoConfig[] = [
  { name: "one", url: "https://example.com/one.git", branch: "main" },
  { name: "two", url: "https://example.com/two.git", branch: "main" },
];
const tmp = () => mkdtempSync(join(tmpdir(), "nw-night-"));
const events = (dir: string) =>
  readFileSync(join(dir, "log.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);

function night(passes: NightState["passes"], end = "2026-12-23T06:00:00.000Z"): NightState {
  return { date: "2026-12-22", startedAt: "2026-12-22T22:00:00.000Z", end, everyMs: 30 * MIN, passes };
}

test("night settings: NIGHT_END defaults to 06:00 and PASS_EVERY_MIN to 30, bad values are refused", () => {
  assert.deepEqual(nightSettings({}), { end: "06:00", everyMin: 30 });
  assert.deepEqual(nightSettings({ NIGHT_END: "05:30", PASS_EVERY_MIN: "1" }), { end: "05:30", everyMin: 1 });
  assert.throws(() => nightSettings({ NIGHT_END: "6am" }), /NIGHT_END/);
  assert.throws(() => nightSettings({ NIGHT_END: "24:00" }), /NIGHT_END/);
  assert.throws(() => nightSettings({ PASS_EVERY_MIN: "0" }), /PASS_EVERY_MIN/);
  assert.throws(() => nightSettings({ PASS_EVERY_MIN: "often" }), /PASS_EVERY_MIN/);
});

test("the night ends at the next time the local clock shows NIGHT_END", () => {
  const evening = new Date(2026, 11, 22, 22, 0);
  assert.equal(nextClock(evening, "06:00").getTime(), new Date(2026, 11, 23, 6, 0).getTime());
  const earlyMorning = new Date(2026, 11, 23, 1, 0);
  assert.equal(nextClock(earlyMorning, "06:00").getTime(), new Date(2026, 11, 23, 6, 0).getTime());
  assert.equal(passId("2026-12-22", 3), "2026-12-22#3");
});

test("nextStep: first pass at once, then one interval after the last start, and never a new pass after the end", () => {
  const at = (iso: string) => new Date(iso);
  assert.deepEqual(nextStep(night([]), at("2026-12-22T22:00:00Z")), { kind: "run", n: 1, resumed: false });
  const one = [{ n: 1, startedAt: "2026-12-22T22:00:00.000Z", finishedAt: "2026-12-22T22:05:00.000Z" }];
  assert.deepEqual(nextStep(night(one), at("2026-12-22T22:10:00Z")), { kind: "wait", until: at("2026-12-22T22:30:00.000Z") });
  assert.deepEqual(nextStep(night(one), at("2026-12-22T22:31:00Z")), { kind: "run", n: 2, resumed: false });
  // A pass that ran past the next start time is followed at once, if that start was before the end.
  assert.deepEqual(nextStep(night(one, "2026-12-22T22:40:00.000Z"), at("2026-12-22T22:50:00Z")), { kind: "run", n: 2, resumed: false });
  assert.deepEqual(nextStep(night(one, "2026-12-22T22:30:00.000Z"), at("2026-12-22T22:10:00Z")), { kind: "end" });
  // A pass cut short is resumed under its own number, even after the end.
  const cut = [{ n: 1, startedAt: "2026-12-22T22:00:00.000Z" }];
  assert.deepEqual(nextStep(night(cut), at("2026-12-23T07:00:00Z")), { kind: "run", n: 1, resumed: true });
});

test("openNight resumes the night in progress and starts a new one after it ended", () => {
  const file = new NightFile(join(tmp(), "state"));
  const evening = new Date(2026, 11, 22, 22, 0);
  const opts = { end: new Date(2026, 11, 23, 6, 0), everyMs: 30 * MIN };
  const first = openNight(file, evening, opts);
  assert.equal(first.date, "2026-12-22");
  const afterMidnight = new Date(2026, 11, 23, 1, 0);
  const resumed = openNight(file, afterMidnight, { ...opts, everyMs: MIN });
  assert.equal(resumed.date, "2026-12-22");
  assert.equal(resumed.everyMs, 30 * MIN, "a resumed night keeps its settings");
  const nextEvening = new Date(2026, 11, 23, 22, 0);
  assert.equal(openNight(file, nextEvening, { ...opts, end: new Date(2026, 11, 24, 6, 0) }).date, "2026-12-23");
});

function countingHandlers(calls: string[], pass: () => number): StepHandlers {
  const make = (stage: string): StepHandlers[string] => (ctx) => {
    calls.push(`${pass()}:${ctx.repo}:${stage}`);
    return { stage };
  };
  return { scout: make("scout"), fixer: make("fixer"), reporter: make("reporter") };
}

test("every pass has its own ledger, so a later pass checks everything again", async () => {
  const dir = tmp();
  let clock = Date.parse("2026-12-22T22:00:00.000Z");
  const now = () => new Date(clock);
  const file = new NightFile(join(dir, "state"));
  const state = openNight(file, now(), { date: "d", end: new Date(clock + 65 * MIN), everyMs: 30 * MIN });
  const logger = new RunLogger(join(dir, "log.jsonl"), now);
  const calls: string[] = [];
  let current = 0;
  let reports = 0;
  await runNight({
    file,
    state,
    logger,
    now,
    sleep: async (ms) => {
      clock += ms;
    },
    afterPass: async () => {
      reports++;
    },
    runOnePass: async (n) => {
      current = n;
      const summary = await runPass({
        repos,
        handlers: countingHandlers(calls, () => current),
        store: new StepStore(file.ledgerPath("d", n)),
        logger: logger.with({ pass: n }),
      });
      clock += 5 * MIN;
      return summary;
    },
  });

  // Passes at 22:00, 22:30 and 23:00; the one at 23:30 would start after the end at 23:05.
  const saved = file.load("d");
  assert.deepEqual(saved?.passes.map((p) => [p.n, p.summary]), [1, 2, 3].map((n) => [n, { done: 6, skipped: 0, failed: 0 }]));
  assert.ok(saved?.passes.every((p) => p.finishedAt));
  assert.equal(calls.length, 18);
  assert.deepEqual(calls.filter((c) => c.endsWith("one:scout")), ["1:one:scout", "2:one:scout", "3:one:scout"]);
  assert.equal(reports, 3);
  const log = events(dir);
  assert.deepEqual(log.filter((e) => e.event === "pass_start").map((e) => e.passId), ["d#1", "d#2", "d#3"]);
  assert.equal(log.filter((e) => e.event === "pass_wait").length, 2);
  assert.equal(log.at(-1)?.event, "night_end");
  assert.ok(log.filter((e) => e.event === "step_start").every((e) => typeof e.pass === "number"));
});

test("a pass that throws is logged and the night goes on with the next pass", async () => {
  const dir = tmp();
  let clock = Date.parse("2026-12-22T22:00:00.000Z");
  const now = () => new Date(clock);
  const file = new NightFile(join(dir, "state"));
  const state = openNight(file, now(), { date: "d", end: new Date(clock + 45 * MIN), everyMs: 30 * MIN });
  await runNight({
    file,
    state,
    logger: new RunLogger(join(dir, "log.jsonl"), now),
    now,
    sleep: async (ms) => {
      clock += ms;
    },
    runOnePass: async (n) => {
      if (n === 1) throw new Error("ledger unreadable");
      return { done: 6, skipped: 0, failed: 0 };
    },
  });
  assert.deepEqual(state.passes.map((p) => p.error ?? "ok"), ["ledger unreadable", "ok"]);
  assert.ok(events(dir).some((e) => e.event === "pass_error" && e.error === "ledger unreadable"));
});

test("pull-the-plug in the second pass: the restart resumes that pass, then the night goes on", async () => {
  const dir = tmp();
  const fixture = new URL("./fixtures/crash-night.ts", import.meta.url).pathname;
  const env = { ...process.env, NIGHT_MS: "4000", PASS_MS: "800" };

  const killed = spawnSync(process.execPath, [fixture, dir], { env: { ...env, CRASH_AT: "2:one:fixer" } });
  assert.equal(killed.signal, "SIGKILL", killed.stderr.toString());
  const file = new NightFile(join(dir, "state"));
  const ledger = (n: number) => new StepStore(file.ledgerPath("test-night", n));
  assert.deepEqual(file.load("test-night")?.passes.map((p) => [p.n, p.finishedAt !== undefined]), [[1, true], [2, false]]);
  assert.equal((await ledger(2).get({ repo: "one", stage: "fixer" }))?.status, "running");

  const resumed = spawnSync(process.execPath, [fixture, dir], { env: { ...env, CRASH_AT: "" } });
  assert.equal(resumed.status, 0, resumed.stderr.toString());
  const passes = file.load("test-night")?.passes ?? [];
  assert.ok(passes.length >= 3, `expected the night to go on after the resumed pass, got ${passes.length} passes`);
  assert.deepEqual(passes.map((p) => p.n), passes.map((_, i) => i + 1));
  assert.ok(passes.every((p) => p.finishedAt));

  for (const { n } of passes) {
    const steps = await ledger(n).list();
    assert.equal(steps.length, 6, `pass ${n} checked every step itself`);
    assert.ok(steps.every((s) => s.status === "done"));
  }
  assert.equal((await ledger(2).get({ repo: "one", stage: "scout" }))?.attempts, 1, "the resumed pass keeps its finished steps");
  assert.equal((await ledger(2).get({ repo: "one", stage: "fixer" }))?.attempts, 2);
  assert.equal((await ledger(2).runs.list()).length, 6, "the crashed run is recovered, not submitted twice");
  assert.equal((await ledger(1).runs.list()).length, 6, "the finished first pass is left alone");

  const log = events(dir);
  const starts = log.filter((e) => e.event === "pass_start").map((e) => [e.pass, e.resumed]);
  assert.deepEqual(starts.slice(0, 3), [[1, false], [2, false], [2, true]]);
  const scoutStarts = (pass: number) => log.filter((e) => e.event === "step_start" && e.pass === pass && e.repo === "one" && e.stage === "scout");
  assert.equal(scoutStarts(2).length, 1);
  assert.equal(scoutStarts(3).length, 1, "the pass after the crash checks again");
});
