// One Scout run on one watched repo, outside the night's ledger: npm run scout -- <repo>
import { join } from "node:path";
import { loadEnv, loadWatchConfig } from "./config.ts";
import { RunLogger, localDate, runDir } from "./logger.ts";
import { runPass } from "./runner.ts";
import { scoutStage } from "./stages.ts";
import { StepStore } from "./step-store.ts";

loadEnv();
const name = process.argv[2];
const { repos } = loadWatchConfig(process.env.WATCH_FILE ?? "watch.json");
const repo = repos.find((r) => r.name === name);
if (!repo) {
  console.error(`usage: npm run scout -- <${repos.map((r) => r.name).join("|")}>`);
  process.exit(2);
}

const now = new Date();
const date = process.env.NIGHT_DATE ?? localDate(now);
const outDir = runDir("runs", date);
const summary = await runPass({
  repos: [repo],
  stages: ["scout"],
  handlers: {
    scout: scoutStage({
      logger: new RunLogger(join(outDir, "scout.jsonl")),
      outDir,
      budgetFile: join("state", date, "model-calls.json"),
    }),
  },
  store: new StepStore(join("state", date, `scout-${repo.name}-${now.getTime()}.json`)),
  logger: new RunLogger(join(outDir, "scout.jsonl")),
});
console.log(summary.failed > 0 ? `Scout failed; see ${outDir}/scout.jsonl` : `${outDir}/findings/${repo.name}.json`);
if (summary.failed > 0) process.exitCode = 1;
