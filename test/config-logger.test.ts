import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadWatchConfig, parseWatchConfig } from "../src/config.ts";
import { RunLogger, localDate, startHeartbeat } from "../src/logger.ts";
import { loadOmega } from "../src/omega.ts";

test("parseWatchConfig accepts repos and defaults the branch", () => {
  const cfg = parseWatchConfig(JSON.stringify({ repos: [{ name: "a", url: "https://github.com/x/a.git" }] }));
  assert.deepEqual(cfg.repos, [{ name: "a", url: "https://github.com/x/a.git", branch: "main" }]);
});

test("parseWatchConfig rejects bad input", () => {
  const bad = (v: unknown) => () => parseWatchConfig(typeof v === "string" ? v : JSON.stringify(v));
  assert.throws(bad("{oops"), /invalid JSON/);
  assert.throws(bad({}), /non-empty array/);
  assert.throws(bad({ repos: [] }), /non-empty array/);
  assert.throws(bad({ repos: ["x"] }), /must be an object/);
  assert.throws(bad({ repos: [{ name: "../evil", url: "https://x/y.git" }] }), /name/);
  assert.throws(bad({ repos: [{ name: "a", url: "git@github.com:x/a.git" }] }), /https/);
  assert.throws(bad({ repos: [{ name: "a", url: "https://x/a.git", branch: "" }] }), /branch/);
  assert.throws(
    bad({ repos: [{ name: "a", url: "https://x/a.git" }, { name: "a", url: "https://x/b.git" }] }),
    /duplicate/,
  );
});

test("the real watch.json is valid", () => {
  assert.ok(loadWatchConfig("watch.json").repos.length >= 1);
});

test("RunLogger writes one timestamped JSON line per call", () => {
  const path = join(mkdtempSync(join(tmpdir(), "nw-log-")), "runs", "d", "log.jsonl");
  const fixed = new Date("2026-12-22T22:00:00.000Z");
  const logger = new RunLogger(path, () => fixed);
  logger.stepStart("a", "scout", 1);
  logger.stepFinish("a", "scout", 12);
  logger.stepError("a", "fixer", "bad");
  const lines = readFileSync(path, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((l) => l.event), ["step_start", "step_finish", "step_error"]);
  assert.ok(lines.every((l) => l.ts === "2026-12-22T22:00:00.000Z"));
});

test("heartbeat logs on an interval and stops", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "nw-hb-")), "log.jsonl");
  const logger = new RunLogger(path);
  const stop = startHeartbeat(logger, () => ({ currentStep: "a:scout" }), 10);
  await new Promise((r) => setTimeout(r, 80));
  stop();
  const count = readFileSync(path, "utf8").trim().split("\n").length;
  assert.ok(count >= 2, `expected at least 2 heartbeats, got ${count}`);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(readFileSync(path, "utf8").trim().split("\n").length, count);
  const first = JSON.parse(readFileSync(path, "utf8").split("\n")[0] as string);
  assert.equal(first.event, "heartbeat");
  assert.equal(first.currentStep, "a:scout");
});

test("localDate formats YYYY-MM-DD", () => {
  assert.equal(localDate(new Date(2026, 11, 5)), "2026-12-05");
});

test("the Omega packages load", async () => {
  const counts = await loadOmega();
  assert.ok(Object.values(counts).every((n) => n > 0));
});
