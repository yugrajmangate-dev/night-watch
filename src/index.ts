import { join } from "node:path";
import { loadEnv, loadWatchConfig } from "./config.ts";
import { RunLogger, localDate, runDir, startHeartbeat } from "./logger.ts";
import { loadOmega } from "./omega.ts";
import { runPass } from "./runner.ts";
import { defaultHandlers } from "./stages.ts";
import { StepStore } from "./step-store.ts";

async function main(): Promise<void> {
  loadEnv();
  const date = process.env.NIGHT_DATE ?? localDate(new Date());
  const config = loadWatchConfig(process.env.WATCH_FILE ?? "watch.json");
  const logger = new RunLogger(join(runDir("runs", date), "log.jsonl"));
  const store = new StepStore(join("state", date, "steps.json"));

  const resumed = store.list().filter((s) => s.status === "done").length;
  logger.log({ event: "start", pid: process.pid, date, repos: config.repos.length, resumedDoneSteps: resumed });

  let current: string | null = null;
  const stopHeartbeat = startHeartbeat(logger, () => ({ currentStep: current }));
  try {
    logger.log({ event: "omega_loaded", exports: await loadOmega() });
    const summary = await runPass({
      repos: config.repos,
      handlers: defaultHandlers,
      store,
      logger,
      onStep: (repo, stage) => {
        current = `${repo}:${stage}`;
      },
    });
    current = null;
    logger.log({ event: "pass_finish", ...summary });
    if (summary.failed > 0) process.exitCode = 1;
  } finally {
    stopHeartbeat();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
