import { ModelInputBudgetError } from "@openbot/shared/model-fetch";
import type { PlanLanguageModel } from "../agents/plan-model";

export const ORCHESTRATION_UNAVAILABLE =
  "Servicio de orquestación no disponible favor de llamar a soporte tecnico.";
export const GEOSPATIAL_UNAVAILABLE =
  "Inteligencia Geoespacial fuera de servicio, favor de contactar a soporte tecnico.";
export const MOTION_CREATIVE_UNAVAILABLE =
  "El equipo creativo no está disponible. Favor de contactar a soporte técnico.";

export class MotionCreativeUnavailable extends Error {
  constructor() {
    super(MOTION_CREATIVE_UNAVAILABLE);
    this.name = "MotionCreativeUnavailable";
  }
}

export const GEOSPATIAL_EVALUATION_UNAVAILABLE =
  "El servicio de evaluacion fallo favor de contactar a soporte tecnico.";

export class GeospatialModelUnavailable extends Error {
  constructor(role: "geospatial" | "evaluator") {
    super(role === "geospatial" ? GEOSPATIAL_UNAVAILABLE : GEOSPATIAL_EVALUATION_UNAVAILABLE);
    this.name = "GeospatialModelUnavailable";
  }
}

export class OrchestrationUnavailable extends Error {
  constructor(options?: ErrorOptions) {
    super(ORCHESTRATION_UNAVAILABLE, options);
    this.name = "OrchestrationUnavailable";
  }
}

/** The configured identity cannot be resolved, so this backup cannot be attempted. */
export class BackupUnavailable extends Error {}

const paymentCodes =
  /^(?:payment[_ -]?required|billing[_ -]?(?:disabled|not[_ -]?enabled|account[_ -]?disabled|hard[_ -]?limit[_ -]?reached)|insufficient[_ -]?(?:quota|credits)|credit[_ -]?balance[_ -]?too[_ -]?low)$/i;
const paymentMessages = [
  /\bpay (?:your|the) outstanding balance\b/i,
  /\b(?:account|subscription|service) (?:has been |is |was )?(?:suspended|disabled) (?:due to|for) non[- ]?payment\b/i,
  /\binvoice (?:is )?(?:past due|unpaid)\b/i,
  /\bbilling (?:account )?(?:is |has been )?(?:disabled|not enabled)\b/i,
  /\b(?:credit balance is too low|insufficient (?:prepaid |paid )?credits|payment required)\b/i,
  /\bpor falta de pago\b/i,
];

export function paymentRequired(error: unknown): boolean {
  function check(value: unknown, depth: number): boolean {
    if (depth > 5) return false;
    if (typeof value === "string")
      return paymentMessages.some((pattern) => pattern.test(value));
    if (!value || typeof value !== "object") return false;
    if (Array.isArray(value))
      return value.slice(0, 12).some((item) => check(item, depth + 1));
    const fields = value as Record<string, unknown>;
    if ([fields.status, fields.statusCode, fields.httpStatus].includes(402))
      return true;
    if (
      [fields.code, fields.reason, fields.type, fields.name].some(
        (code) => typeof code === "string" && paymentCodes.test(code),
      )
    )
      return true;
    if (
      typeof fields.responseBody === "string" &&
      fields.responseBody.length <= 32_768
    ) {
      try {
        if (check(JSON.parse(fields.responseBody), depth + 1)) return true;
      } catch {
        /* The structured fields below are still available. */
      }
    }
    return [
      fields.message,
      fields.cause,
      fields.data,
      fields.diagnostic,
      fields.error,
      fields.details,
      fields.innererror,
      fields.innerError,
    ].some((item) => check(item, depth + 1));
  }
  return check(error, 0);
}

type Attempt<T> = (() => Promise<T>) | undefined;

export class ModelContentRefusal extends Error {}

/** Used only around inference and response validation. */
export function canFailOverAgent(error: unknown, depth = 0): boolean {
  if (depth > 5 || !error || typeof error !== "object") return true;
  if (Array.isArray(error)) return error.slice(0, 12).every(item => canFailOverAgent(item, depth + 1));
  if (error instanceof ModelInputBudgetError || error instanceof ModelContentRefusal)
    return false;
  const info = error as Record<string, unknown>;
  if (["AbortError", "ApprovalRefusedError", "HeadlessToolSuspension"].includes(String(info.name)))
    return false;
  const policy = /\b(?:safety|blocklist|prohibited[_ -]content|recitation|spii|model[_ -]armor|content[_ -]filter(?:ed)?|content[_ -]policy[_ -]violation|responsibleaipolicyviolation|guardrail[_ -]intervened)\b/i;
  if ([info.message, info.code, info.reason, info.finishReason].some(
    (value) => typeof value === "string" && policy.test(value),
  )) return false;
  if (typeof info.responseBody === "string" && info.responseBody.length <= 32768) {
    let payload: unknown;
    try { payload = JSON.parse(info.responseBody); } catch { /* Non-JSON diagnostic. */ }
    if (!canFailOverAgent(payload, depth + 1)) return false;
  }
  return [info.details, info.diagnostic, info.cause, info.error, info.data, info.innererror].every(
    (value) => canFailOverAgent(value, depth + 1),
  );
}

export async function withAgentFailover<T>(
  attempts: readonly Attempt<T>[],
  signal?: AbortSignal,
): Promise<T> {
  let lastError: unknown;
  for (const attempt of attempts) {
    signal?.throwIfAborted();
    if (!attempt) continue;
    try {
      return await attempt();
    } catch (error) {
      signal?.throwIfAborted();
      if (!canFailOverAgent(error)) throw error;
      lastError = error;
    }
  }
  throw new OrchestrationUnavailable({ cause: lastError });
}

type StreamResult = Awaited<ReturnType<PlanLanguageModel["doStream"]>>;
type StreamPart =
  StreamResult["stream"] extends ReadableStream<infer Part> ? Part : never;

/** Wait for the first substantive event. Once released, the stream owns its errors. */
async function openStream(
  model: PlanLanguageModel,
  options: Parameters<PlanLanguageModel["doStream"]>[0],
): Promise<StreamResult> {
  const result = await model.doStream(options);
  const reader = result.stream.getReader();
  const opening: StreamPart[] = [];
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) throw new Error("Agent inference returned no content.");
      if (next.value.type === "error") throw next.value.error;
      if (next.value.type === "finish") {
        validateFinish(next.value.finishReason.unified);
        throw new Error("Agent inference returned no content.");
      }
      opening.push(next.value);
      if (
        opening.length >= 16 ||
        ![
          "stream-start",
          "response-metadata",
          "text-start",
          "reasoning-start",
          "raw",
        ].includes(next.value.type)
      )
        break;
    }
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  }
  return {
    ...result,
    stream: new ReadableStream<StreamPart>({
      async pull(controller) {
        const initial = opening.shift();
        if (initial) {
          controller.enqueue(initial);
          return;
        }
        const next = await reader.read();
        if (next.done) controller.close();
        else controller.enqueue(next.value);
      },
      cancel: (reason) => reader.cancel(reason),
    }),
  };
}

function validateFinish(reason: string) {
  if (reason === "content-filter") throw new ModelContentRefusal("Content filter.");
  if (["length", "error", "unknown", "other"].includes(reason))
    throw new Error(`Agent inference ended before completion (${reason}).`);
}

export function agentFailoverModel(
  primary: PlanLanguageModel,
  ...backups: readonly (PlanLanguageModel | undefined)[]
): PlanLanguageModel {
  const models = [primary, ...backups];
  return {
    specificationVersion: "v3",
    provider: primary.provider,
    modelId: primary.modelId,
    // Inline attachments so every provider receives a portable prompt.
    supportedUrls: {},
    doGenerate: (options) =>
      withAgentFailover(
        models.map((model) => model && (async () => {
          const result = await model.doGenerate(options);
          validateFinish(result.finishReason.unified);
          if (!result.content.length) throw new Error("Agent inference returned no content.");
          return result;
        })),
        options.abortSignal,
      ),
    doStream: (options) =>
      withAgentFailover(
        models.map((model) => model && (() => openStream(model, options))),
        options.abortSignal,
      ),
  };
}
