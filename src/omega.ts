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
