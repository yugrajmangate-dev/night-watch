import type { RunOutput } from "@future-agi/omega-core";

/** The output of an Omega run whose work happened in code: just its JSON content, no messages. */
export function codeRunOutput(id: string, agentId: string, content: string, sessionId = id, traceId = id): RunOutput {
  return { id, agentId, sessionId, traceId, content, messages: [], toolResults: [], learningItems: [], memoriesWritten: [] };
}

/**
 * The Omega packages the crew will run on. Only the three npm packages from the
 * @future-agi scope are used. This loads them and reports what each exports, so the
 * run log shows the worker started on Omega.
 */
export async function loadOmega(): Promise<Record<string, number>> {
  const [core, sdk, memory] = await Promise.all([
    import("@future-agi/omega-core"),
    import("@future-agi/omega-sdk"),
    import("@future-agi/omega-memory"),
  ]);
  return {
    "omega-core": Object.keys(core).length,
    "omega-sdk": Object.keys(sdk).length,
    "omega-memory": Object.keys(memory).length,
  };
}
