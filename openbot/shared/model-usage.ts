/** Public telemetry contains counts only: never prompts, deployment URLs or credentials. */
export type TokenUsage = { input: number; output: number; total: number };
/** Local estimates for the latest prepared request. Provider-reported usage is separate. */
export type ModelRequestBreakdown = {
  instructions: number;
  currentTurn: number;
  history: number;
  toolResults: number;
  toolSchemas: number;
  other: number;
  outputReserve: number;
  inputLimit: number;
  contextTokensSaved?: number;
  sampledAt: number;
};
export type BudgetSnapshot = {
  since: number;
  sampledAt: number;
  tokensPerMinute: number;
  requestsPerMinute: number;
  reservedTokens: number;
  requestsInMinute: number;
  requests: number;
  queued: number;
  readyAt: number;
  cooldownUntil: number;
  reportedResponses: number;
  unreportedResponses: number;
  actual: TokenUsage;
  actualInMinute: TokenUsage;
  requestBreakdown?: ModelRequestBreakdown;
};
export type ModelUsage = BudgetSnapshot & {
  id: string;
  provider: string;
  model: string;
};
export type UsageSource = {
  id: string;
  label: string;
  available: boolean;
  models: ModelUsage[];
};
export type UsageStatus = "active" | "unused" | "unavailable";
export type UsageModelDefinition = {
  provider: string;
  model: string;
  role: string;
  /** A configured service, rather than a reference model in the shipped catalogue. */
  sourceId?: string;
};
export type UsageCatalogModel = {
  id: string;
  provider: string;
  model: string;
  roles: string[];
  status: UsageStatus;
  measurements: {
    sourceId: string;
    label: string;
    snapshot: ModelUsage | null;
  }[];
};
export type ModelUsageReport = {
  sampledAt: number;
  sources: UsageSource[];
  catalog?: UsageCatalogModel[];
};

/** The same observations back both consumed tokens and estimated spend. */
export function summarizeUsage(
  measurements: UsageCatalogModel["measurements"],
) {
  const tokens: TokenUsage = { input: 0, output: 0, total: 0 };
  let recent = 0;
  let known = 0;
  let partial = measurements.length === 0;
  for (const { snapshot } of measurements) {
    if (
      !snapshot ||
      (snapshot.reportedResponses === 0 &&
        (snapshot.requests > 0 || snapshot.unreportedResponses > 0))
    ) {
      partial = true;
      continue;
    }
    known++;
    partial ||= snapshot.unreportedResponses > 0;
    for (const key of ["input", "output", "total"] as const)
      tokens[key] += snapshot.actual[key];
    recent += snapshot.actualInMinute.total;
  }
  return {
    tokens: known ? tokens : null,
    recent: known ? recent : null,
    partial,
  };
}

const object = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
const count = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;

/** AI SDK v3, LangChain, OpenAI/Anthropic JSON and Gemini usage metadata. */
export function tokenUsage(value: unknown): TokenUsage | undefined {
  const usage = object(value);
  const input = count(
    object(usage.inputTokens).total ??
      usage.input_tokens ??
      usage.prompt_tokens ??
      usage.promptTokenCount,
  );
  let output = count(
    object(usage.outputTokens).total ??
      usage.output_tokens ??
      usage.completion_tokens ??
      usage.candidatesTokenCount,
  );
  // Gemini reports thoughts separately from visible candidate tokens.
  if (output !== undefined && usage.candidatesTokenCount !== undefined)
    output += count(usage.thoughtsTokenCount) ?? 0;
  if (input === undefined || output === undefined) return undefined;
  // Anthropic's raw input_tokens excludes its cache creation/read tokens.
  const allInput =
    input +
    (count(usage.cache_creation_input_tokens) ?? 0) +
    (count(usage.cache_read_input_tokens) ?? 0);
  return {
    input: allInput,
    output,
    total:
      count(usage.total_tokens ?? usage.totalTokenCount) ?? allInput + output,
  };
}
