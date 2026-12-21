import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createProviderFromModel, createRetryingModelProvider, modelErrorHttpStatus } from "@future-agi/omega-core";
import type { ModelProvider } from "@future-agi/omega-core";

export const DEFAULT_MODEL = "google:gemini-3.5-flash-lite";
export const DEFAULT_MAX_CALLS = 200;

export interface ModelSettings {
  model: string;
  maxCalls: number;
}

export function modelSettings(env: NodeJS.ProcessEnv = process.env): ModelSettings {
  const maxCalls = Number(env.NIGHT_MAX_MODEL_CALLS || DEFAULT_MAX_CALLS);
  if (!Number.isInteger(maxCalls) || maxCalls < 0) throw new Error("NIGHT_MAX_MODEL_CALLS must be a whole number, 0 or more");
  return { model: env.OMEGA_MODEL || DEFAULT_MODEL, maxCalls };
}

export class ModelBudgetError extends Error {
  constructor(max: number) {
    super(`model call budget for the night is used up (${max} calls)`);
    this.name = "ModelBudgetError";
  }
}

/**
 * Counts the night's model calls in a file, so a restart does not reset the budget. A call is written down
 * before it is sent: a crash can only make the count too high, never too low.
 */
export class ModelBudget {
  readonly max: number;
  private readonly path: string;

  constructor(path: string, max: number) {
    this.path = path;
    this.max = max;
  }

  used(): number {
    let text: string;
    try {
      text = readFileSync(this.path, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return 0;
      throw err;
    }
    const calls = (JSON.parse(text) as { calls?: unknown }).calls;
    if (typeof calls !== "number") throw new Error(`${this.path} has no call count`);
    return calls;
  }

  /** Reserve one call, or throw when none is left. */
  take(): void {
    const used = this.used();
    if (used >= this.max) throw new ModelBudgetError(this.max);
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ calls: used + 1 }));
    renameSync(tmp, this.path);
  }
}

export interface RetryNotice {
  attempt: number;
  delayMs: number;
  status: number | null;
}

export interface GuardOptions {
  budget: ModelBudget;
  onRetry?: (notice: RetryNotice) => void;
  baseDelayMs?: number;
}

/**
 * Put the night budget and the backoff around a provider. The budget sits inside the retry layer, so every
 * request that leaves the machine counts, retries included. HTTP 429 and 503 are sent again after an
 * exponential, jittered wait, or after the wait the vendor asks for when that is at most a minute.
 */
export function guardModel(base: ModelProvider, opts: GuardOptions): ModelProvider {
  const budgeted: ModelProvider = {
    id: base.id,
    supports: base.supports,
    capabilities: base.capabilities,
    limits: base.limits,
    generate: (request) => {
      opts.budget.take();
      return base.generate(request);
    },
  };
  return createRetryingModelProvider(budgeted, {
    maxRetries: 5,
    baseDelayMs: opts.baseDelayMs ?? 2_000,
    maxDelayMs: 60_000,
    maxRetryAfterMs: 60_000,
    isTransient: (err) => [429, 503].includes(modelErrorHttpStatus(err) ?? 0),
    isAdditionalReplaySafe: (err) => [429, 503].includes(modelErrorHttpStatus(err) ?? 0),
    onRetry: ({ attempt, delayMs, error }) =>
      opts.onRetry?.({ attempt, delayMs: Math.round(delayMs), status: modelErrorHttpStatus(error) ?? null }),
  });
}

/** The configured model, through Omega's own vendor routes, with its built-in retry off so ours is the only one. */
export function createNightModel(
  model: string,
  opts: GuardOptions,
  transport: { apiKey?: string; fetch?: typeof fetch } = {},
): ModelProvider {
  const base = createProviderFromModel(model, {
    ...transport,
    retry: false,
    nativeStructuredOutput: false,
    timeoutMs: 120_000,
  });
  return guardModel(base, opts);
}
