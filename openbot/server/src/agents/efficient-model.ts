import { pilotExecution } from "@openbot/shared/pilot-execution";
import { resolveModel } from "@copilotkit/runtime/v2";
import {
  deploymentBudget,
  estimateTokens,
  requestTokenComponents,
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
import { type ChatContext, projectChatPrompt } from "./chat-context";
import { observedToolFailure, safeToolName } from "../openduet/failure-summary";

type Options = Parameters<PlanLanguageModel["doStream"]>[0];

const localFinish = {
  finishReason: { unified: "stop" as const, raw: undefined },
  usage: {
    inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 0, text: 0, reasoning: 0 },
  },
};

/** The SDK can prepare the next step before its runtime emits the failed tool receipt. */
export function stopAfterToolFailure(model: PlanLanguageModel): PlanLanguageModel {
  const failed = ({ prompt, abortSignal }: Options) => {
    abortSignal?.throwIfAborted();
    for (let i = prompt.length - 1; i >= 0; i--) {
      const message = prompt[i]!;
      if (message.role !== "tool") break;
      if (message.content.some(part => {
        if (part.type !== "tool-result") return false;
        const name = safeToolName(part.toolName);
        const output = part.output;
        return output.type === "error-text" || output.type === "error-json" ||
          !!(name && (output.type === "text" || output.type === "json") &&
            observedToolFailure(name, output.value));
      })) return true;
    }
    return false;
  };
  // The turn observer already reports the actual receipt. End the extra SDK step locally.
  return {
    specificationVersion: "v3",
    get provider() { return model.provider; },
    get modelId() { return model.modelId; },
    get supportedUrls() { return model.supportedUrls; },
    async doGenerate(options) {
      if (!failed(options)) return model.doGenerate(options);
      return { content: [], warnings: [], ...localFinish };
    },
    async doStream(options) {
      if (!failed(options)) return model.doStream(options);
      return { stream: new ReadableStream({ start(controller) {
        controller.enqueue({ type: "stream-start", warnings: [] });
        controller.enqueue({ type: "finish", ...localFinish });
        controller.close();
      } }) };
    },
  };
}

// CopilotKit always adds two state-changing tools after reading the server configuration.
// Apply the selected names to the final SDK call as well as to the executable registry.
export function restrictModelTools(
  model: PlanLanguageModel,
  names: ReadonlySet<string>,
  coordination?: { name: string; settled: () => boolean; exclusive?: boolean; finalReply?: () => string | undefined;
    localCall?: { name: string; input: Record<string, unknown> } },
): PlanLanguageModel {
  const restrict = (options: Options): Options => {
    const settled = coordination?.settled();
    const tools = options.tools?.filter((tool) => names.has(tool.name) &&
      (!coordination?.exclusive || (!settled && tool.name===coordination.name)) &&
      !(settled && tool.name === coordination?.name));
    const choice = coordination && !settled && tools?.some(tool => tool.name === coordination.name)
      ? { type: "tool" as const, toolName: coordination.name }
      : options.toolChoice;
    return {
      ...options,
      tools,
      toolChoice:
        tools?.length && (choice?.type !== "tool" || tools.some(tool => tool.name === choice.toolName))
          ? choice
          : { type: "none" },
    };
  };
  const boundCall = (prepared: Options) => {
    const call = coordination?.localCall;
    if (!call || prepared.toolChoice?.type !== "tool" || prepared.toolChoice.toolName !== call.name) return;
    prepared.abortSignal?.throwIfAborted();
    return { type: "tool-call" as const, toolCallId: crypto.randomUUID(), toolName: call.name, input: JSON.stringify(call.input) };
  };
  const toolFinish = { ...localFinish, finishReason: { unified: "tool-calls" as const, raw: undefined } };
  return {
    specificationVersion: "v3",
    get provider() {
      return model.provider;
    },
    get modelId() {
      return model.modelId;
    },
    get supportedUrls() {
      return model.supportedUrls;
    },
    async doGenerate(options) {
      const reply = coordination?.finalReply?.();
      if (reply) return { content: [{ type: "text", text: reply }], warnings: [], ...localFinish };
      const prepared = restrict(options);
      const bound = boundCall(prepared);
      if (bound) return { content: [bound], warnings: [], ...toolFinish };
      const required = coordination && !coordination.settled();
      for (let attempt = 0; ; attempt++) {
        const result = await model.doGenerate(prepared);
        if (!required) return result;
        if (result.content.some(part => part.type === "tool-call"))
          return { ...result, content: result.content.filter(part => part.type !== "text") };
        if (attempt) throw new Error(result.finishReason.unified === "length"
          ? "MAX_TOKENS al preparar la llamada del orquestador."
          : "El orquestador no emitió la llamada solicitada.");
        options.abortSignal?.throwIfAborted();
      }
    },
    async doStream(options) {
      const reply = coordination?.finalReply?.();
      if (reply) return { stream: new ReadableStream({ start(controller) {
        const id = crypto.randomUUID();
        controller.enqueue({ type: "stream-start", warnings: [] });
        controller.enqueue({ type: "text-start", id });
        controller.enqueue({ type: "text-delta", id, delta: reply });
        controller.enqueue({ type: "text-end", id });
        controller.enqueue({ type: "finish", ...localFinish });
        controller.close();
      } }) };
      const prepared = restrict(options);
      const bound = boundCall(prepared);
      if (bound) return { stream: new ReadableStream({ start(controller) {
        controller.enqueue({ type: "stream-start", warnings: [] });
        controller.enqueue({ type: "tool-input-start", id: bound.toolCallId, toolName: bound.toolName });
        controller.enqueue({ type: "tool-input-delta", id: bound.toolCallId, delta: bound.input });
        controller.enqueue({ type: "tool-input-end", id: bound.toolCallId });
        controller.enqueue(bound);
        controller.enqueue({ type: "finish", ...toolFinish });
        controller.close();
      } }) };
      if (!coordination || coordination.settled()) return model.doStream(prepared);
      // A planning step is bounded by the model output budget. Hold its preamble
      // until the SDK can receive the actual call; final answers still stream.
      for (let attempt = 0; ; attempt++) {
        const result = await model.doStream(prepared);
        const reader = result.stream.getReader();
        const chunks: (typeof result.stream extends ReadableStream<infer Part> ? Part : never)[] = [];
        try {
          while (true) {
            const item = await reader.read();
            if (item.done) break;
            if (!item.value.type.startsWith("text-")) chunks.push(item.value);
          }
        } finally { reader.releaseLock(); }
        if (chunks.some(part => part.type === "tool-call" || part.type === "error"))
          return { ...result, stream: new ReadableStream({ start(controller) {
            for (const part of chunks) controller.enqueue(part);
            controller.close();
          } }) };
        if (attempt) throw new Error(
          chunks.some(part => part.type === "finish" && part.finishReason.unified === "length")
            ? "MAX_TOKENS al preparar la llamada del orquestador."
            : "El orquestador no emitió la llamada solicitada.",
        );
        options.abortSignal?.throwIfAborted();
      }
    },
  };
}

export function prepareModelCall(
  options: Options,
  budget: ModelBudget,
  initialTools: readonly string[] = [],
  archive?: ChatContext,
): Options & { maxOutputTokens: number } {
  const originalTokens = estimateTokens(options.prompt) + estimateTokens(options.tools);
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
  let workflowStarted = false;
  const turnStart = Math.max(0, options.prompt.findLastIndex(message => message.role === "user"));
  for (const message of options.prompt.slice(turnStart)) {
    if (message.role === "assistant") {
      for (const part of message.content) {
        if (part.type !== "tool-call") continue;
        if (part.toolName === LOAD_TOOLS)
          requested = requestedTools(part.input);
        if (part.toolName === "run_multi_agent_workflow" || part.toolName === "resume_multi_agent_workflow")
          workflowStarted = true;
      }
    }
  }
  const maxOutputTokens = Math.min(
    options.maxOutputTokens ?? 2_048,
    budget.policy.outputTokens,
  );
  const inputLimit = Math.min(
    budget.policy.inputTokens,
    budget.policy.tokensPerMinute - maxOutputTokens,
  );
  const providerTools = options.tools?.filter(tool => tool.type !== "function") ?? [];
  const essentialPrompt = options.prompt.filter((message, index) =>
    index >= turnStart || ["system", "developer"].includes(message.role),
  );
  const toolTarget = Math.max(0, Math.min(
    Math.floor(inputLimit / 3),
    inputLimit - estimateTokens(essentialPrompt) - estimateTokens(providerTools) -
      estimateTokens(options.responseFormat) - 128,
  ));
  const requiredTools = [
    ...(archive ? [archive.tool.name] : []),
    ...(options.toolChoice?.type === "tool" ? [options.toolChoice.toolName] : []),
    ...(workflowStarted ? ["perform_workflow_action", "resume_multi_agent_workflow", "get_multi_agent_workflow"] : []),
  ];
  const catalog = selectToolCatalog(
    (options.tools ?? []).filter((tool) => tool.type === "function"),
    requested,
    requiredTools,
    toolTarget,
  );
  if (catalog.directory)
    options = {
      ...options,
      tools: [...catalog.tools, ...providerTools],
      prompt: [
        { role: "system", content: catalog.directory },
        ...options.prompt,
      ],
    };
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
  const components = (messages: Options["prompt"]) =>
    requestTokenComponents(messages, options.tools, {
      inputLimit,
      outputReserve: maxOutputTokens,
      overhead: estimateTokens(options.responseFormat) + 128,
    });
  const fixedOverhead =
    estimateTokens(options.responseFormat) +
    estimateTokens([{ role: "system", content: HISTORY_NOTICE }]) + 128;
  const fit = (prompt: Options["prompt"], reserve: number) =>
    fitHistory({
      messages: prompt,
      role: (message) => message.role,
      cost: (message) => estimateTokens(message) + 4,
      instructions: (message) =>
        message.role === "tool" &&
        message.content.some((part) => part.type === "tool-result" && part.toolName === "computer_project_instructions"),
      overhead: fixedOverhead + estimateTokens(options.tools) + reserve,
      budget: inputLimit,
      softBudget: historyTarget,
      conversationReserve: 2_048,
    });
  const canRecover = archive && options.tools?.some((tool) => tool.name === archive.tool.name);
  let view = canRecover ? projectChatPrompt(options.prompt, archive, inputLimit) : undefined;
  function requireReader() {
    if (!archive?.unreadRequest().length) return;
    const reader = options.tools?.find((tool) => tool.name === archive.tool.name);
    if (reader)
      options = { ...options, tools: [reader], toolChoice: { type: "tool", toolName: archive.tool.name } };
  }
  if (canRecover) requireReader();
  let fitted: ReturnType<typeof fit>;
  try {
    try {
      fitted = fit(view?.prompt ?? options.prompt, estimateTokens(view?.notebook));
    } catch (error) {
      if (!canRecover) throw error;
      view = projectChatPrompt(options.prompt, archive, inputLimit, true);
      requireReader();
      fitted = fit(view.prompt, estimateTokens(view.notebook));
    }
  } catch (error) {
    budget.recordRequestBreakdown(components(options.prompt));
    throw error;
  }
  let prompt: Options["prompt"] = fitted.omittedTurns
    ? [{ role: "system", content: HISTORY_NOTICE }, ...fitted.messages]
    : fitted.messages;
  if (fitted.omittedTurns && view?.notebook.length) {
    const firstUser = prompt.findIndex((message) => message.role === "user");
    if (firstUser >= 0) {
      // Merge into the current prompt without inserting a fake user turn into the SDK history.
      const target = prompt[firstUser];
      const note = view.notebook[0];
      if (target?.role === "user" && note?.role === "user") {
        prompt = [...prompt];
        prompt[firstUser] = { ...target, content: [...note.content, ...target.content] };
      }
    }
  }
  if (canRecover && !view?.hasPages && !fitted.omittedTurns &&
      !(options.toolChoice?.type === "tool" && options.toolChoice.toolName === archive.tool.name)) {
    options = {
      ...options,
      tools: options.tools?.filter((tool) => tool.name !== archive.tool.name),
    };
  }
  budget.recordRequestBreakdown({
    ...components(prompt),
    contextTokensSaved: Math.max(0, originalTokens - estimateTokens(prompt) - estimateTokens(options.tools)),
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
    prompt,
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
  archive?: ChatContext,
  failOverOnQuota = false,
): PlanLanguageModel {
  let inner: PlanLanguageModel | undefined;
  const resolved = () =>
    (inner ??= resolveModel(model, apiKey) as PlanLanguageModel);
  const budget =
    suppliedBudget ??
    deploymentBudget(provider, modelId, modelEndpoint(provider));
  const prepare = async (options: Options) => {
    const prepared = prepareModelCall(options, budget, initialTools, archive);
    await budget.reserve(
      estimateTokens(prepared.prompt) +
        estimateTokens(prepared.tools) +
        estimateTokens(prepared.responseFormat) +
        128 +
        prepared.maxOutputTokens,
      options.abortSignal,
      failOverOnQuota,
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
  const implementation: PlanLanguageModel = {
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
  return {
    specificationVersion:"v3",
    get provider(){return implementation.provider;},
    get modelId(){return implementation.modelId;},
    get supportedUrls(){return implementation.supportedUrls;},
    doGenerate(options){
      const gate=pilotExecution.getStore();
      return gate?gate.useModel(modelId,options.abortSignal,async()=>implementation.doGenerate(options)):implementation.doGenerate(options);
    },
    doStream(options){
      const gate=pilotExecution.getStore();
      if(!gate)return implementation.doStream(options);
      return new Promise((resolve,reject)=>{
        void gate.useModel(modelId,options.abortSignal,async()=>{
          const result=await implementation.doStream(options);
          const [output,completion]=result.stream.tee();
          resolve({...result,stream:output});
          await completion.pipeTo(new WritableStream({write(){}}),{signal:options.abortSignal});
        }).catch(reject);
      });
    },
  };
}
