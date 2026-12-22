// Test helper: runs a pass and kills itself (no cleanup) when it reaches CRASH_AT=<repo>:<stage>.
import { join } from "node:path";
import { RunLogger } from "../../src/logger.ts";
import { runPass } from "../../src/runner.ts";
import { StepStore } from "../../src/step-store.ts";
import type { StepHandlers } from "../../src/types.ts";

const dir = process.argv[2] as string;
const crashAt = process.env.CRASH_AT;

const handler = (stage: string): StepHandlers[string] => (ctx) => {
  if (crashAt === `${ctx.repo}:${stage}`) process.kill(process.pid, "SIGKILL");
  return { stage, repo: ctx.repo };
};

await runPass({
  repos: [
    { name: "one", url: "https://example.com/one.git", branch: "main" },
    { name: "two", url: "https://example.com/two.git", branch: "main" },
  ],
  handlers: { scout: handler("scout"), fixer: handler("fixer"), reporter: handler("reporter") },
  store: new StepStore(join(dir, "steps.json")),
  logger: new RunLogger(join(dir, "log.jsonl")),
  staleAfterMs: 300,
});
