import {
  deploymentBudget,
  estimateTokens,
  type ModelBudget,
} from "./model-budget";

/** Local admission failure; never includes prompt, tool output or credentials. */
export class ModelInputBudgetError extends Error {
  constructor(
    readonly estimatedInputTokens: number,
    readonly inputTokenLimit: number,
  ) {
    super(
      `La petición al modelo supera el presupuesto de entrada: ${estimatedInputTokens} tokens estimados; límite ${inputTokenLimit}. Repara o compacta la entrada antes de reintentar; esperar no resuelve este límite.`,
    );
    this.name = "ModelInputBudgetError";
  }
}

/** Admission for direct JSON calls (Vertex research, titles, routing, voice summaries).
 * Retries stay with the caller. Bodies, credentials and provider errors are never logged here.
 */
export function budgetedModelFetch(
  provider: string,
  model: string,
  endpoint: string,
  request: typeof fetch = globalThis.fetch,
  environment: Record<string, string | undefined> = process.env,
  suppliedBudget?: ModelBudget,
): typeof fetch {
  const budget =
    suppliedBudget ?? deploymentBudget(provider, model, endpoint, environment);
  return (async (url: RequestInfo | URL, init?: RequestInit) => {
    if (typeof init?.body !== "string")
      throw new Error("Model budget requires a JSON request body.");
    const body = JSON.parse(init.body) as Record<string, unknown>;
    const generation = body.generationConfig as
      | Record<string, unknown>
      | undefined;
    const field = generation
      ? "maxOutputTokens"
      : "max_tokens" in body
        ? "max_tokens"
        : "max_output_tokens" in body
          ? "max_output_tokens"
          : "max_completion_tokens";
    const target = generation ?? body;
    const outputTokens = Math.min(
      Number(target[field]) || 2_048,
      budget.policy.outputTokens,
    );
    target[field] = outputTokens;
    const inputTokens = estimateTokens(body) + 128;
    if (inputTokens > budget.policy.inputTokens)
      throw new ModelInputBudgetError(inputTokens, budget.policy.inputTokens);
    await budget.reserve(inputTokens + outputTokens, init.signal ?? undefined);
    const response = await request(url, {
      ...init,
      body: JSON.stringify(body),
    });
    budget.observe(response.headers, response.status);
    // These callers use non-streaming JSON. Cloning preserves the response consumed by the caller.
    if (
      response.ok &&
      response.headers.get("content-type")?.includes("application/json")
    ) {
      const payload = await response
        .clone()
        .json()
        .catch(() => null);
      budget.recordUsage(payload?.usage ?? payload?.usageMetadata);
    }
    return response;
  }) as typeof fetch;
}
