// Test helper: runs a short night of passes and kills itself (no cleanup) at CRASH_AT=<pass>:<repo>:<stage>.
// The night ends NIGHT_MS after the first start, with a pass every PASS_MS; a restart keeps both.
import { join } from "node:path";
import { RunLogger } from "../../src/logger.ts";
import { NightFile, openNight, runNight } from "../../src/night-loop.ts";
import { runPass } from "../../src/runner.ts";
import { StepStore } from "../../src/step-store.ts";
import type { StepHandlers } from "../../src/types.ts";

const dir = process.argv[2] as string;
const crashAt = process.env.CRASH_AT;
const now = new Date();
const file = new NightFile(join(dir, "state"));
const state = openNight(file, now, {
  date: "test-night",
  end: new Date(now.getTime() + Number(process.env.NIGHT_MS)),
  everyMs: Number(process.env.PASS_MS),
});
const logger = new RunLogger(join(dir, "log.jsonl"));
logger.log({ event: "start", pid: process.pid });

let pass = 0;
const handler = (stage: string): StepHandlers[string] => (ctx) => {
  if (crashAt === `${pass}:${ctx.repo}:${stage}`) process.kill(process.pid, "SIGKILL");
  return { stage, repo: ctx.repo, pass };
};

await runNight({
  file,
  state,
  logger,
  runOnePass: (n) => {
    pass = n;
    return runPass({
      repos: [
        { name: "one", url: "https://example.com/one.git", branch: "main" },
        { name: "two", url: "https://example.com/two.git", branch: "main" },
      ],
      handlers: { scout: handler("scout"), fixer: handler("fixer"), reporter: handler("reporter") },
      store: new StepStore(file.ledgerPath(state.date, n)),
      logger: logger.with({ pass: n }),
      staleAfterMs: 300,
    });
  },
});
