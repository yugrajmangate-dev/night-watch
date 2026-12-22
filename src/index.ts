// The night: npm run night. Passes over every watched repo until NIGHT_END, one morning report for them all.
import { join } from "node:path";
import { loadEnv, loadWatchConfig } from "./config.ts";
import { pushAllowed } from "./fixer.ts";
import { RunLogger, runDir, startHeartbeat } from "./logger.ts";
import { NightFile, nextClock, nightSettings, openNight, runNight } from "./night-loop.ts";
import type { NightState } from "./night-loop.ts";
import { loadOmega } from "./omega.ts";
import { writeMorningReport } from "./reporter.ts";
import type { PassLedger, ReportSource } from "./reporter.ts";
import { runPass } from "./runner.ts";
import { nightHandlers } from "./stages.ts";
import { StepStore } from "./step-store.ts";

/** Keep one ledger per pass in step with the night's state, so the report always sees every pass. */
function syncLedgers(file: NightFile, state: NightState, ledgers: PassLedger[]): void {
  for (const { n, startedAt, finishedAt } of state.passes) {
    let ledger = ledgers.find((l) => l.n === n);
    if (!ledger) {
      ledger = { n, store: new StepStore(file.ledgerPath(state.date, n)) };
      ledgers.push(ledger);
    }
    Object.assign(ledger, { startedAt, finishedAt });
  }
}

async function main(): Promise<void> {
  loadEnv();
  const settings = nightSettings();
  const config = loadWatchConfig(process.env.WATCH_FILE ?? "watch.json");
  const file = new NightFile("state");
  const now = new Date();
  const state = openNight(file, now, {
    end: nextClock(now, settings.end),
    everyMs: settings.everyMin * 60_000,
    date: process.env.NIGHT_DATE || undefined,
  });
  const { date } = state;
  const outDir = runDir("runs", date);
  const logger = new RunLogger(join(outDir, "log.jsonl"));
  const ledgers: PassLedger[] = [];
  syncLedgers(file, state, ledgers);
  const report: ReportSource = { date, repos: config.repos.map((r) => r.name), passes: ledgers, outDir, allowPush: pushAllowed() };

  const open = state.passes.at(-1)?.finishedAt === undefined ? ledgers.at(-1) : undefined;
  const resumed = open ? (await open.store.list()).filter((s) => s.status === "done").length : 0;
  logger.log({
    event: "start",
    pid: process.pid,
    date,
    repos: config.repos.length,
    nightEnd: state.end,
    passEveryMin: state.everyMs / 60_000,
    passesSoFar: state.passes.length,
    resumedDoneSteps: resumed,
  });

  const beat = { pass: null as number | null, currentStep: null as string | null, nextPassAt: null as string | null };
  const stopHeartbeat = startHeartbeat(logger, () => ({ ...beat }));
  try {
    logger.log({ event: "omega_loaded", exports: await loadOmega() });
    await runNight({
      file,
      state,
      logger,
      runOnePass: async (n) => {
        Object.assign(beat, { pass: n, nextPassAt: null });
        syncLedgers(file, state, ledgers);
        const passLogger = logger.with({ pass: n });
        const summary = await runPass({
          repos: config.repos,
          handlers: nightHandlers({ logger: passLogger, outDir, budgetFile: join("state", date, "model-calls.json"), report }),
          store: (ledgers.find((l) => l.n === n) as PassLedger).store,
          logger: passLogger,
          onStep: (repo, stage) => {
            beat.currentStep = `${repo}:${stage}`;
          },
        });
        beat.currentStep = null;
        return summary;
      },
      afterPass: async () => {
        syncLedgers(file, state, ledgers);
        console.log(await writeMorningReport(report, true));
      },
      onWait: (until) => {
        Object.assign(beat, { pass: null, nextPassAt: until.toISOString() });
      },
    });
    syncLedgers(file, state, ledgers);
    console.log(await writeMorningReport(report, true));
    const last = state.passes.at(-1);
    if (last?.error || (last?.summary?.failed ?? 0) > 0) process.exitCode = 1;
  } finally {
    stopHeartbeat();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
