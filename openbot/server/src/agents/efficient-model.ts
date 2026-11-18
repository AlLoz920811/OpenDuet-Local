import { resolveModel } from "@copilotkit/runtime/v2";
import {
  deploymentBudget,
  estimateTokens,
  fitHistory,
  HISTORY_NOTICE,
  type ModelBudget,
  modelEndpoint,
} from "@openbot/shared/model-budget";
import {
  LOAD_TOOLS,
  requestedTools,
  selectToolCatalog,
} from "@openbot/shared/tool-catalog";
import type { PlanLanguageModel } from "./plan-model";

type Options = Parameters<PlanLanguageModel["doStream"]>[0];

// CopilotKit always adds two state-changing tools after reading the server configuration.
// Apply the selected names to the final SDK call as well as to the executable registry.
export function restrictModelTools(model: PlanLanguageModel, names: ReadonlySet<string>): PlanLanguageModel {
  const restrict = (options: Options): Options => {
    const tools = options.tools?.filter((tool) => names.has(tool.name));
    const choice = options.toolChoice;
    return {
      ...options, tools,
      toolChoice: tools?.length && (choice?.type !== "tool" || names.has(choice.toolName)) ? choice : { type: "none" },
    };
  };
  return {
    specificationVersion: "v3",
    get provider() { return model.provider; },
    get modelId() { return model.modelId; },
    get supportedUrls() { return model.supportedUrls; },
    doGenerate: (options) => model.doGenerate(restrict(options)),
    doStream: (options) => model.doStream(restrict(options)),
  };
}

export function prepareModelCall(
  options: Options,
  budget: ModelBudget,
  initialTools: readonly string[] = [],
): Options & { maxOutputTokens: number } {
  // These contracts use optional properties and are validated by the tool executor. Responses
  // otherwise normalizes them into required properties, causing invented ids/empty branches.
  // Preserve an explicitly strict contract; never change its schema or execution checks.
  options = {
    ...options,
    tools: options.tools?.map((tool) =>
      tool.type === "function" && tool.strict == null
        ? { ...tool, strict: false }
        : tool,
    ),
  };
  let requested: string[] = [...initialTools];
  for (const message of options.prompt) {
    if (message.role === "user") requested = [...initialTools];
    if (message.role === "assistant")
      for (const part of message.content)
        if (part.type === "tool-call" && part.toolName === LOAD_TOOLS)
          requested = requestedTools(part.input);
  }
  if (options.toolChoice?.type === "tool")
    requested.push(options.toolChoice.toolName);
  const catalog = selectToolCatalog(
    (options.tools ?? []).filter((tool) => tool.type === "function"),
    requested,
  );
  const providerTools =
    options.tools?.filter((tool) => tool.type !== "function") ?? [];
  if (catalog.directory)
    options = {
      ...options,
      tools: [...catalog.tools, ...providerTools],
      prompt: [
        { role: "system", content: catalog.directory },
        ...options.prompt,
      ],
    };
  const maxOutputTokens = Math.min(
    options.maxOutputTokens ?? 2_048,
    budget.policy.outputTokens,
  );
  const historyTarget = Math.max(
    256,
    Math.floor(budget.policy.tokensPerMinute / 2) - maxOutputTokens,
  );
  if (
    estimateTokens(options.prompt) + estimateTokens(options.tools) >
    Math.min(budget.policy.inputTokens, historyTarget)
  ) {
    console.info(
      JSON.stringify({
        type: "model-context-components",
        systems: options.prompt
          .filter((message) => message.role === "system")
          .map((message) => ({
            tokens: estimateTokens(message.content),
            jsonBlocks: [
              ...message.content.matchAll(/```json\s*([\s\S]*?)```/g),
            ].map((match) => estimateTokens(match[1])),
          })),
        tools: options.tools
          ?.map((tool) => ({
            name: tool.name,
            tokens: estimateTokens(tool),
            description: estimateTokens(
              "description" in tool ? tool.description : undefined,
            ),
          }))
          .sort((a, b) => b.tokens - a.tokens)
          .slice(0, 10),
      }),
    );
  }
  const fitted = fitHistory({
    messages: options.prompt,
    role: (message) => message.role,
    cost: (message) => estimateTokens(message) + 4,
    instructions: (message) =>
      Array.isArray(message.content) &&
      message.content.some(
        (part) =>
          "toolName" in part &&
          part.toolName === "computer_project_instructions",
      ),
    overhead:
      estimateTokens(options.tools) +
      estimateTokens(options.responseFormat) +
      estimateTokens([{ role: "system", content: HISTORY_NOTICE }]) +
      128,
    budget: Math.min(
      budget.policy.inputTokens,
      budget.policy.tokensPerMinute - maxOutputTokens,
    ),
    // Leave room for a tool result and final answer in the same minute. This is a soft history
    // target: the current turn and project instructions still get the full hard input allowance.
    softBudget: historyTarget,
    conversationReserve: 2_048,
  });
  if (fitted.omittedTurns)
    console.info(
      JSON.stringify({
        type: "model-context-budget",
        omittedTurns: fitted.omittedTurns,
        estimatedInputTokens: fitted.inputTokens,
      }),
    );
  return {
    ...options,
    maxOutputTokens,
    prompt: fitted.omittedTurns
      ? [{ role: "system", content: HISTORY_NOTICE }, ...fitted.messages]
      : fitted.messages,
  };
}

/** The same v3 seam for OpenAI and Anthropic, including every step of a tools loop. */
export function efficientModel(
  model: string | PlanLanguageModel,
  provider: string,
  modelId: string,
  apiKey?: string,
  suppliedBudget?: ModelBudget,
  initialTools: readonly string[] = [],
): PlanLanguageModel {
  let inner: PlanLanguageModel | undefined;
  const resolved = () =>
    (inner ??= resolveModel(model, apiKey) as PlanLanguageModel);
  const budget =
    suppliedBudget ??
    deploymentBudget(provider, modelId, modelEndpoint(provider));
  const prepare = async (options: Options) => {
    const prepared = prepareModelCall(options, budget, initialTools);
    await budget.reserve(
      estimateTokens(prepared.prompt) +
        estimateTokens(prepared.tools) +
        estimateTokens(prepared.responseFormat) +
        128 +
        prepared.maxOutputTokens,
      options.abortSignal,
    );
    return prepared;
  };
  const failed = (error: unknown): never => {
    if (error && typeof error === "object") {
      const details = error as {
        responseHeaders?: Record<string, string>;
        statusCode?: number;
      };
      budget.observe(details.responseHeaders, details.statusCode);
    }
    // The SDK owns its bounded retry policy. This wrapper never replays a stream or an agent run.
    throw error;
  };
  return {
    specificationVersion: "v3",
    get provider() {
      return resolved().provider;
    },
    get modelId() {
      return resolved().modelId;
    },
    get supportedUrls() {
      return resolved().supportedUrls;
    },
    async doGenerate(options) {
      const prepared = await prepare(options);
      try {
        const result = await resolved().doGenerate(prepared);
        budget.observe(result.response?.headers);
        budget.recordUsage(result.usage);
        return result;
      } catch (error) {
        return failed(error);
      }
    },
    async doStream(options) {
      const prepared = await prepare(options);
      try {
        const result = await resolved().doStream(prepared);
        budget.observe(result.response?.headers);
        let recorded = false;
        return {
          ...result,
          stream: result.stream.pipeThrough(
            new TransformStream({
              transform(part, controller) {
                if (part.type === "finish" && !recorded) {
                  budget.recordUsage(part.usage);
                  recorded = true;
                }
                controller.enqueue(part);
              },
            }),
          ),
        };
      } catch (error) {
        return failed(error);
      }
    },
  };
}
