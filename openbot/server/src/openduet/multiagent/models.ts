import { agentExecutionSignal } from "@openbot/shared/agent-execution";
import {
  deploymentBudget,
  estimateTokens,
  modelEndpoint,
} from "@openbot/shared/model-budget";
import { budgetedModelFetch } from "@openbot/shared/model-fetch";
import { LOAD_TOOLS, requestedTools } from "@openbot/shared/tool-catalog";
import { createResearcher, SpecialistFailure } from "../specialists";
import { paymentRequired } from "../orchestration-failover";
import type { OrchestrationRole } from "../orchestration-models";
import { agentModels, isVertexModel, WorkflowWaiting } from "./contracts";

export type ModelResponse = {
  status?: string;
  servedModel?: string;
  output?: Record<string, unknown>[];
  usage?: Record<string, unknown>;
  incomplete_details?: { reason?: string };
};
export type AgentModelRun = {
  geospatial?: boolean;
  providerIndex?: number;
  servedModel?: string;
  validate: (response: ModelResponse) => void;
};
export type MotionModelTier = 0 | 1 | 2;
export type MotionModelScope = {
  current: () => Promise<MotionModelTier>;
  advance: (tier: MotionModelTier) => Promise<MotionModelTier>;
};
export type MotionModelRun = {
  scope?: MotionModelScope;
  validate?: (response: ModelResponse) => void;
};
export type ModelCall = (
  model: string,
  effort: string,
  body: Record<string, unknown>,
  signal: AbortSignal,
  role?: OrchestrationRole,
  agentRun?: AgentModelRun,
  motionRun?: MotionModelRun,
) => Promise<ModelResponse>;

/** The complete request is measured; only loaded schemas may return to the lazy directory. */
export function projectResponseToolSchemas(
  body: Record<string, unknown>,
  inputLimit: number,
) {
  const beforeTokens = estimateTokens(body) + 128;
  const tools = Array.isArray(body.tools) ? body.tools : [];
  const loader = tools.find(
    (tool) => tool?.type === "function" && tool.name === LOAD_TOOLS,
  );
  if (beforeTokens <= inputLimit || !loader)
    return {
      body,
      beforeTokens,
      afterTokens: beforeTokens,
      retired: [] as string[],
    };
  // A single explicit reload is the recovery path offered by the lazy directory.
  // Do not immediately evict that same schema again and trap the model in a loop.
  const input = Array.isArray(body.input) ? body.input : [];
  const latestLoad = input.findLast(
    (item) => item?.type === "function_call" && item.name === LOAD_TOOLS,
  );
  const requested = latestLoad ? requestedTools(latestLoad.arguments) : [];
  let protectedName: string | undefined;
  if (requested.length === 1) {
    const receipt = input.findLast(
      (item) =>
        item?.type === "function_call_output" &&
        item.call_id === latestLoad.call_id,
    );
    try {
      const loaded = JSON.parse(receipt?.output ?? "null")?.loaded;
      if (
        Array.isArray(loaded) &&
        loaded.length === 1 &&
        loaded[0] === requested[0]
      )
        protectedName = requested[0];
    } catch {
      /* An unconfirmed request never pins a schema. */
    }
  }
  const candidates = tools
    .filter(
      (tool) =>
        tool?.type === "function" &&
        typeof tool.name === "string" &&
        tool.name !== LOAD_TOOLS &&
        tool.name !== "read_observation" &&
        tool.name !== protectedName,
    )
    .sort((a, b) => estimateTokens(b) - estimateTokens(a));
  const retired: string[] = [];
  let projected = body;
  let afterTokens = beforeTokens;
  for (const tool of candidates) {
    retired.push(tool.name);
    projected = {
      ...body,
      tools: tools.filter((item) => !retired.includes(item?.name)),
      instructions: `${typeof body.instructions === "string" ? body.instructions : ""}\nLoaded tool schemas were returned to the lazy directory because the complete request exceeded its input allowance. The currently callable set is exactly the supplied tools array. Grants and approvals have not changed. Use load_tools to load only the next necessary tool; do not repeat completed actions. Deferred names: ${retired.join(", ")}.`,
    };
    afterTokens = estimateTokens(projected) + 128;
    if (afterTokens <= Math.max(0, inputLimit - 512)) break;
  }
  // If even the minimal request cannot fit, leave normal typed admission in
  // charge. Never omit instructions, history, receipts or permissions to make room.
  return { body: projected, beforeTokens, afterTokens, retired };
}
/** Provider diagnostics omit request content, credentials and quoted values. */
export function sanitizedModelError(value: unknown, credential: string) {
  const error =
    value && typeof value === "object" && "error" in value
      ? (value as { error: unknown }).error
      : undefined;
  const fields =
    error && typeof error === "object"
      ? (error as Record<string, unknown>)
      : {};
  const identifier = (input: unknown) =>
    typeof input === "string" &&
    input !== credential &&
    /^[a-zA-Z0-9_.[\]-]{1,100}$/.test(input)
      ? input
      : undefined;
  const message =
    typeof fields.message === "string"
      ? fields.message
          .replaceAll(credential, "[redacted]")
          .replace(
            /\b(?:Bearer|api[-_ ]?key)\s*[:=]?\s*[^,\s]+/gi,
            "[redacted]",
          )
          .replace(/https?:\/\/\S+/gi, "[url]")
          .replace(/(['"])(?:\\.|(?!\1).)*\1/g, "[quoted]")
          .replace(/\b[A-Za-z0-9_-]{32,}\b/g, "[redacted]")
          .replace(/\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/g, "[email]")
          .slice(0, 500)
      : undefined;
  return {
    code: identifier(fields.code),
    param: identifier(fields.param),
    message,
  };
}
export class ModelRequestError extends Error {
  constructor(
    readonly status: number,
    readonly diagnostic: ReturnType<typeof sanitizedModelError>,
  ) {
    super(
      `Model request failed (${status}).${diagnostic.code ? ` Code: ${diagnostic.code}.` : ""}${diagnostic.param ? ` Parameter: ${diagnostic.param}.` : ""}`,
    );
    this.name = "ModelRequestError";
  }
}
export function createModelCall(
  key: string,
  request: typeof fetch = fetch,
  options: { retryIncomplete?: boolean; maxOutputTokens?: number } = {},
): ModelCall {
  const base = process.env.OPENAI_BASE_URL?.replace(/\/$/, "");
  if (!base || !key)
    throw new Error("Multi-agent model configuration is incomplete.");
  const endpoint = modelEndpoint("openai");
  const requests = new Map<string, typeof fetch>();
  const forModel = (model: string) => {
    let bound = requests.get(model);
    if (!bound) {
      bound = budgetedModelFetch("openai", model, endpoint, request, process.env, undefined, true);
      requests.set(model, bound);
    }
    return bound;
  };
  // Register real, idle counters at startup, before the first specialist call.
  // Reuse the exact same budget for execution; registration sends no requests.
  for (const config of Object.values(agentModels))
    if (!isVertexModel(config.model)) forModel(config.model);
  return async (model, effort, body, signal) => {
    // Honor the configured deployment allowance; a hidden 2048-token cap also
    // counted reasoning and could truncate a specialist after its tools succeeded.
    const policy = deploymentBudget("openai", model, endpoint).policy;
    const maxOutputTokens = Math.min(policy.outputTokens, options.maxOutputTokens ?? Infinity);
    for (let attempt = 1; ; attempt++) {
      const inputLimit = Math.min(policy.inputTokens, policy.tokensPerMinute - maxOutputTokens);
      const projection = projectResponseToolSchemas(
        {
          ...body,
          ...(attempt > 1
            ? {
                instructions: `${typeof body.instructions === "string" ? body.instructions : ""} The previous generation reached its output token limit. Return a concise, complete response satisfying the schema and task. Avoid duplicating code and tool output across fields. Use the saved observations; do not repeat completed actions merely to report them.`,
              }
            : {}),
          model,
          store: false,
          reasoning: { effort },
          max_output_tokens: maxOutputTokens,
        },
        inputLimit,
      );
      if (projection.retired.length)
        console.info(
          JSON.stringify({
            type: "specialist-tool-schema-projection",
            model,
            beforeTokens: projection.beforeTokens,
            afterTokens: projection.afterTokens,
            inputTokenLimit: inputLimit,
            retired: projection.retired,
          }),
        );
      if (Array.isArray(body.tools))
        console.info(
          JSON.stringify({
            type: "specialist-request-budget",
            model,
            estimatedInputTokens:
              estimateTokens(JSON.parse(JSON.stringify(projection.body))) + 128,
            inputTokenLimit: inputLimit,
            toolCount: Array.isArray(projection.body.tools)
              ? projection.body.tools.length
              : 0,
          }),
        );
      const response = await forModel(model)(`${base}/responses`, {
        method: "POST",
        redirect: "error",
        signal,
        headers: {
          authorization: `Bearer ${key}`,
          "api-key": key,
          "content-type": "application/json",
        },
        body: JSON.stringify(projection.body),
      }).catch((error: unknown) => {
        if (
          !signal.aborted &&
          error instanceof Error &&
          (/cuota|presupuesto de tokens|espera superaría/i.test(
            error.message,
          ) ||
            error.name === "TimeoutError")
        )
          throw new WorkflowWaiting(
            "Model quota is busy; resume this workflow after the cooldown shown in Consumo.",
          );
        throw error;
      });
      if (!response.ok) {
        const error = await response.json().catch(() => undefined);
        const diagnostic = sanitizedModelError(
          error,
          key,
        );
        if (paymentRequired({ status: response.status, data: error }))
          throw new ModelRequestError(402, diagnostic);
        if ([429, 502, 503, 504].includes(response.status))
          throw new WorkflowWaiting(
            `Model provider is temporarily unavailable (${response.status}); resume this workflow after its cooldown.`,
          );
        console.warn(
          JSON.stringify({
            type: "multiagent-provider-error",
            model,
            status: response.status,
            ...diagnostic,
          }),
        );
        throw new ModelRequestError(response.status, diagnostic);
      }
      const result = (await response.json()) as ModelResponse;
      if (result.status === "completed") return result;
      if (paymentRequired(result))
        throw new ModelRequestError(402, sanitizedModelError(result, key));
      if (
        result.status === "incomplete" &&
        result.incomplete_details?.reason === "max_output_tokens" &&
        options.retryIncomplete !== false &&
        attempt === 1
      ) {
        // Only retry generation. Partial tool calls never leave this adapter, and
        // earlier completed tools remain in the original checkpoint/input.
        console.info(
          JSON.stringify({
            type: "multiagent-generation-retry",
            model,
            reason: "max_output_tokens",
            maxOutputTokens,
            attempt,
          }),
        );
        continue;
      }
      const reportedReason = result.incomplete_details?.reason ?? "unknown";
      const reason = ["max_output_tokens", "content_filter"].includes(
        reportedReason,
      )
        ? reportedReason
        : "unknown";
      throw new Error(`Model response was incomplete (${reason}).`);
    }
  };
}
export function responseText(response: ModelResponse) {
  return (response.output ?? [])
    .flatMap((item) =>
      item.type === "message" && Array.isArray(item.content)
        ? item.content
        : [],
    )
    .filter(
      (item) => item.type === "output_text" && typeof item.text === "string",
    )
    .map((item) => item.text)
    .join("\n");
}
export const readinessTool = {
  type: "function",
  name: "readiness_probe",
  description: "Return a synthetic readiness marker; no side effects.",
  strict: true,
  parameters: {
    type: "object",
    properties: { value: { type: "string", enum: ["READY"] } },
    required: ["value"],
    additionalProperties: false,
  },
};
export type Readiness = {
  model: string;
  status: "ready" | "unavailable" | "not_checked";
  checkedAt?: string;
  tools?: boolean;
  grounded?: boolean;
  reason?: string;
};
export function createModelReadiness(call: ModelCall, project: string) {
  const states = new Map<string, Readiness>(
    [...new Set(Object.values(agentModels).map((agent) => agent.model))].map(
      (model) => [model, { model, status: "not_checked" }],
    ),
  );
  let pending: Promise<Readiness[]> | undefined;
  let lastCheck = 0;
  async function verify() {
    for (const model of states.keys()) {
      try {
        if (model === "gemini-4-argon") {
          const answer = await createResearcher(project)(
            "Locate the official Python documentation for the print built-in. Return its URL and one short sentence.",
            agentExecutionSignal(110000),
          );
          states.set(model, {
            model,
            status: answer.sources?.length ? "ready" : "unavailable",
            grounded: Boolean(answer.sources?.length),
            checkedAt: new Date().toISOString(),
          });
        } else {
          const response = await call(
            model,
            "low",
            {
              input: "Call readiness_probe with value READY.",
              tools: [readinessTool],
              tool_choice: { type: "function", name: "readiness_probe" },
            },
            agentExecutionSignal(60000),
          );
          const tool = response.output?.find(
            (item) =>
              item.type === "function_call" && item.name === "readiness_probe",
          );
          const valid =
            !!tool && JSON.parse(String(tool.arguments)).value === "READY";
          // A second turn proves continuation with actual function output, not only schema acceptance.
          const final =
            valid && tool
              ? await call(
                  model,
                  "low",
                  {
                    input: [
                      {
                        role: "user",
                        content: "Call readiness_probe, then reply READY.",
                      },
                      ...(response.output ?? []),
                      {
                        type: "function_call_output",
                        call_id: tool.call_id,
                        output: "READY",
                      },
                    ],
                    tools: [readinessTool],
                  },
                  agentExecutionSignal(60000),
                )
              : undefined;
          states.set(model, {
            model,
            status:
              final && responseText(final).includes("READY")
                ? "ready"
                : "unavailable",
            tools: valid,
            checkedAt: new Date().toISOString(),
          });
        }
      } catch (error) {
        states.set(model, {
          model,
          status: "unavailable",
          reason:
            error instanceof SpecialistFailure
              ? error.code
              : error instanceof Error && error.name === "TimeoutError"
                ? "timeout"
                : "model_check_failed",
          checkedAt: new Date().toISOString(),
        });
      }
    }
    return [...states.values()];
  }
  return {
    get: () => [...states.values()],
    running: () => Boolean(pending),
    check: () => {
      if (pending) return pending;
      if (Date.now() - lastCheck < 30000)
        return Promise.resolve([...states.values()]);
      lastCheck = Date.now();
      pending = verify().finally(() => {
        pending = undefined;
      });
      return pending;
    },
  };
}
