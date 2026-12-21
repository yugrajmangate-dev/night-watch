import { join } from "node:path";
import { loadEnv, loadWatchConfig } from "./config.ts";
import { pushAllowed } from "./fixer.ts";
import { RunLogger, localDate, runDir, startHeartbeat } from "./logger.ts";
import { loadOmega } from "./omega.ts";
import { writeMorningReport } from "./reporter.ts";
import { runPass } from "./runner.ts";
import { nightHandlers } from "./stages.ts";
import { StepStore } from "./step-store.ts";

async function main(): Promise<void> {
  loadEnv();
  const date = process.env.NIGHT_DATE ?? localDate(new Date());
  const config = loadWatchConfig(process.env.WATCH_FILE ?? "watch.json");
  const outDir = runDir("runs", date);
  const logger = new RunLogger(join(outDir, "log.jsonl"));
  const store = new StepStore(join("state", date, "durable-runs.json"));

  const report = { date, repos: config.repos.map((r) => r.name), store, outDir, allowPush: pushAllowed() };

  const resumed = (await store.list()).filter((s) => s.status === "done").length;
  logger.log({ event: "start", pid: process.pid, date, repos: config.repos.length, resumedDoneSteps: resumed });

  let current: string | null = null;
  const stopHeartbeat = startHeartbeat(logger, () => ({ currentStep: current }));
  try {
    logger.log({ event: "omega_loaded", exports: await loadOmega() });
    const summary = await runPass({
      repos: config.repos,
      handlers: nightHandlers({ logger, outDir, budgetFile: join("state", date, "model-calls.json"), report }),
      store,
      logger,
      onStep: (repo, stage) => {
        current = `${repo}:${stage}`;
      },
    });
    current = null;
    logger.log({ event: "pass_finish", ...summary });
    console.log(await writeMorningReport(report, true));
    if (summary.failed > 0) process.exitCode = 1;
  } finally {
    stopHeartbeat();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
