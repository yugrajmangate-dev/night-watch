import { CrewTaskError, OmegaApp, agent, defineCrew } from "@future-agi/omega-core";
import type { Crew, RunOutput } from "@future-agi/omega-core";
import type { Json } from "./types.ts";

const DUTIES: Record<string, { name: string; duty: string; expected: string }> = {
  scout: { name: "Scout", duty: "Inspect {repo} and rate what the checks find.", expected: "Findings JSON" },
  fixer: { name: "Fixer", duty: "Fix the safe findings in {repo}; keep only what passes the tests.", expected: "Verified patches" },
  reporter: { name: "Reporter", duty: "Report on {repo}: checked, fixed, open, and what went wrong.", expected: "The morning report" },
};

/** Does the work of one stage and returns a short receipt. Throws when the stage failed. */
export type StageRunner = (stage: string) => Promise<Json>;

/**
 * The app the crew runs on. A crew task calls `run` with the task's agent; here that hands the stage to the
 * durable step worker, so a task that finished before a crash returns at once and is not done twice. The
 * model work happens inside the step, where Scout, Fixer and Reporter run with their own tools.
 */
class DurableCrewApp extends OmegaApp {
  private readonly runStage: StageRunner;

  constructor(stages: readonly string[], runStage: StageRunner) {
    const members = stages.map((id) =>
      agent({ id, name: DUTIES[id]?.name ?? id, instructions: DUTIES[id]?.duty ?? id, memory: false, learning: false }),
    );
    super({ agents: members, askAgents: false });
    this.runStage = runStage;
  }

  override async run(agentId: string): Promise<RunOutput> {
    const receipt = await this.runStage(agentId);
    const id = `crew:${agentId}:${Date.now()}`;
    return {
      id,
      agentId,
      sessionId: id,
      traceId: id,
      content: JSON.stringify(receipt),
      messages: [],
      toolResults: [],
      learningItems: [],
      memoriesWritten: [],
    };
  }
}

/** One crew for one repo: a task per stage, in order, each given the receipts of the tasks before it. */
export function nightCrew(stages: readonly string[], runStage: StageRunner): Crew {
  return defineCrew({
    app: new DurableCrewApp(stages, runStage),
    tasks: stages.map((stage, i) => ({
      id: stage,
      agent: stage,
      description: DUTIES[stage]?.duty ?? `Run ${stage} on {repo}.`,
      expectedOutput: DUTIES[stage]?.expected ?? "A receipt",
      context: stages.slice(0, i),
    })),
  });
}

/** The error a stage threw, taken out of Omega's crew error. */
export function crewCause(err: unknown): unknown {
  return err instanceof CrewTaskError && err.cause !== undefined ? err.cause : err;
}
