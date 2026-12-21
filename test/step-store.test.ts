import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StepStore, stepKey } from "../src/step-store.ts";

function tmpFile(): string {
  return join(mkdtempSync(join(tmpdir(), "nw-store-")), "state", "steps.json");
}

test("stepKey combines repo and stage", () => {
  assert.equal(stepKey({ repo: "apptrack", stage: "scout" }), "apptrack:scout");
});

test("new store is empty", () => {
  const store = new StepStore(tmpFile());
  assert.deepEqual(store.list(), []);
  assert.equal(store.isDone({ repo: "a", stage: "scout" }), false);
});

test("markStarted then markDone persists to disk and survives reload", () => {
  const path = tmpFile();
  const store = new StepStore(path);
  const step = { repo: "a", stage: "scout" };
  assert.equal(store.markStarted(step), 1);
  assert.equal(store.get(step)?.status, "running");
  store.markDone(step, { findings: 2 });

  const reloaded = new StepStore(path);
  assert.equal(reloaded.isDone(step), true);
  assert.deepEqual(reloaded.get(step)?.result, { findings: 2 });
  assert.ok(reloaded.get(step)?.finishedAt);
});

test("a step recorded as running is not done after reload", () => {
  const path = tmpFile();
  new StepStore(path).markStarted({ repo: "a", stage: "scout" });
  const reloaded = new StepStore(path);
  assert.equal(reloaded.isDone({ repo: "a", stage: "scout" }), false);
  assert.equal(reloaded.get({ repo: "a", stage: "scout" })?.status, "running");
});

test("markFailed records the error and a retry increments attempts", () => {
  const store = new StepStore(tmpFile());
  const step = { repo: "a", stage: "fixer" };
  store.markStarted(step);
  store.markFailed(step, "boom");
  assert.equal(store.get(step)?.status, "failed");
  assert.equal(store.get(step)?.error, "boom");
  assert.equal(store.markStarted(step), 2);
  store.markDone(step, null);
  assert.equal(store.get(step)?.error, undefined);
});

test("markDone for a step never started throws", () => {
  const store = new StepStore(tmpFile());
  assert.throws(() => store.markDone({ repo: "a", stage: "x" }, null), /never started/);
});

test("saves leave no temp files behind", () => {
  const path = tmpFile();
  const store = new StepStore(path);
  store.markStarted({ repo: "a", stage: "scout" });
  store.markDone({ repo: "a", stage: "scout" }, 1);
  const files = readdirSync(join(path, ".."));
  assert.deepEqual(files, ["steps.json"]);
  assert.equal(JSON.parse(readFileSync(path, "utf8")).version, 1);
});

test("an unsupported file format is rejected", () => {
  const path = tmpFile();
  new StepStore(path).markStarted({ repo: "a", stage: "s" });
  writeFileSync(path, JSON.stringify({ version: 2, steps: {} }));
  assert.throws(() => new StepStore(path), /unsupported format/);
});

test("a corrupt file is rejected instead of silently reset", () => {
  const path = tmpFile();
  new StepStore(path).markStarted({ repo: "a", stage: "s" });
  writeFileSync(path, "{not json");
  assert.throws(() => new StepStore(path));
});
