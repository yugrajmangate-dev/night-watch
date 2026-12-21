import type { StepHandlers } from "./types.ts";

/**
 * Placeholder handlers. The Scout, Fixer and Reporter agents replace these in later steps;
 * the durable worker around them does not change.
 */
export const defaultHandlers: StepHandlers = {
  scout: (ctx) => ({ stage: "scout", repo: ctx.repo, findings: [], implemented: false }),
  fixer: (ctx) => ({ stage: "fixer", repo: ctx.repo, patches: [], implemented: false }),
  reporter: (ctx) => ({ stage: "reporter", repo: ctx.repo, implemented: false }),
};
