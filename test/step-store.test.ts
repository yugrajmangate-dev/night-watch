import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { StepStore, stepKey, stepOf } from "../src/step-store.ts";
import { StepWorker } from "../src/step-worker.ts";
import type { Json, StepId } from "../src/types.ts";

function tmpFile(): string {
  return join(mkdtempSync(join(tmpdir(), "nw-store-")), "state", "durable-runs.json");
}

function worker(path: string, execute: (step: StepId) => Promise<Json>): StepWorker {
  return new StepWorker({ store: new StepStore(path), execute, staleAfterMs: 300 });
}

const scout = { repo: "a", stage: "scout" };

test("stepKey combines repo and stage, and stepOf reads a step from run metadata", () => {
  assert.equal(stepKey({ repo: "apptrack", stage: "scout" }), "apptrack:scout");
  assert.deepEqual(stepOf({ ...scout, other: 1 }), scout);
  assert.equal(stepOf({ repo: "a" }), undefined);
  assert.equal(stepOf(undefined), undefined);
});

test("new store is empty", async () => {
  const store = new StepStore(tmpFile());
  assert.deepEqual(await store.list(), []);
  assert.equal(await store.isDone(scout), false);
});

test("a step is running on disk while it works, then done with its result after a reload", async () => {
  const path = tmpFile();
  let during: string | undefined;
  await worker(path, async () => {
    during = (await new StepStore(path).get(scout))?.status;
    return { findings: 2 };
  }).run(scout);
  assert.equal(during, "running");

  const record = await new StepStore(path).get(scout);
  assert.equal(record?.status, "done");
  assert.equal(record?.attempts, 1);
  assert.deepEqual(record?.result, { findings: 2 });
  assert.ok(record?.finishedAt);
});

test("a failed step keeps its error, and a retry counts a second attempt and clears it", async () => {
  const path = tmpFile();
  const failed = await worker(path, async () => {
    throw new Error("boom");
  }).run(scout);
  assert.equal(failed.status, "failed");
  assert.equal(failed.error, "boom");

  const retried = await worker(path, async () => null).run(scout);
  assert.equal(retried.status, "done");
  assert.equal(retried.attempts, 2);
  assert.equal(retried.error, undefined);
  assert.equal(retried.result, null);
});

test("a live worker's step is not taken over, even when it outlasts the stale limit", async () => {
  const path = tmpFile();
  let calls = 0;
  const execute = async () => {
    calls++;
    await new Promise((r) => setTimeout(r, 900));
    return calls;
  };
  const first = worker(path, execute).run(scout);
  await new Promise((r) => setTimeout(r, 100));
  const second = worker(path, execute).run(scout);
  assert.deepEqual([(await first).result, (await second).result], [1, 1]);
  assert.equal(calls, 1);
});

test("finished writes leave no temp files or locks behind", async () => {
  const path = tmpFile();
  await worker(path, async () => 1).run(scout);
  const left = readdirSync(dirname(path)).filter((f) => /\.(tmp|lock|dead)/.test(f));
  assert.deepEqual(left, []);
});

test("a corrupt or replaced file is rejected instead of silently reset", async () => {
  for (const text of ["{not json", "[]"]) {
    const path = tmpFile();
    await worker(path, async () => 1).run(scout);
    writeFileSync(path, text);
    await assert.rejects(new StepStore(path).list());
  }
});
