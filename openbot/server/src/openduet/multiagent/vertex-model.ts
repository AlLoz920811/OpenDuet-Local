import type { ModelBudget } from "@openbot/shared/model-budget";
import { budgetedModelFetch } from "@openbot/shared/model-fetch";
import { GoogleAuth } from "google-auth-library";
import { WorkflowWaiting } from "./contracts";
import type { ModelCall, ModelResponse } from "./models";

const MODEL = "gemini-3.8-flash";
type RecordValue = Record<string, unknown>;
type Content = { role: string; parts: RecordValue[] };
function record(value: unknown): RecordValue {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as RecordValue)
    : {};
}
function decode(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/** Keep native model contents verbatim: Gemini validates thought signatures on
 * continuation. The normalized entries serve the existing runner, not replay. */
function contentsFor(input: unknown): Content[] {
  if (typeof input === "string")
    return [{ role: "user", parts: [{ text: input }] }];
  if (!Array.isArray(input)) throw new Error("Vertex input must be messages.");
  const contents: Content[] = [];
  const calls = new Map<string, RecordValue>();
  for (const raw of input) {
    const item = record(raw);
    if (item.type === "provider_message" && item.provider === "google") {
      const content = record(item.content);
      if (content.role !== "model" || !Array.isArray(content.parts))
        throw new Error("Invalid saved Vertex model content.");
      contents.push(content as Content);
    } else if (item.type === "function_call") {
      calls.set(String(item.call_id), item);
    } else if (item.type === "function_call_output") {
      const call = calls.get(String(item.call_id));
      if (!call || typeof call.name !== "string")
        throw new Error("Vertex tool output has no matching call.");
      const part = {
        functionResponse: {
          name: call.name,
          ...(typeof call.nativeId === "string" ? { id: call.nativeId } : {}),
          response: { result: decode(item.output) },
        },
      };
      const last = contents.at(-1);
      if (last?.role === "user" && last.parts.every((p) => p.functionResponse))
        last.parts.push(part);
      else contents.push({ role: "user", parts: [part] });
    } else if (
      item.provider !== "google" &&
      (item.role === "user" || item.role === "assistant")
    ) {
      const text =
        typeof item.content === "string"
          ? item.content
          : Array.isArray(item.content)
            ? item.content
                .map(record)
                .map((p) => p.text)
                .filter((t) => typeof t === "string")
                .join("\n")
            : "";
      if (text)
        contents.push({
          role: item.role === "assistant" ? "model" : "user",
          parts: [{ text }],
        });
    }
  }
  return contents;
}

function normalize(payload: RecordValue): ModelResponse {
  const candidate = record(
    Array.isArray(payload.candidates) ? payload.candidates[0] : undefined,
  );
  const content = record(candidate.content);
  if (candidate.finishReason !== "STOP" || !Array.isArray(content.parts))
    throw new Error("Vertex model response was incomplete.");
  const output: RecordValue[] = [
    { type: "provider_message", provider: "google", content },
  ];
  for (const raw of content.parts) {
    const part = record(raw);
    if (part.functionCall) {
      const call = record(part.functionCall);
      if (
        typeof call.name !== "string" ||
        !call.name ||
        !call.args ||
        typeof call.args !== "object" ||
        Array.isArray(call.args)
      )
        throw new Error("Vertex returned an invalid function call.");
      output.push({
        type: "function_call",
        provider: "google",
        call_id: typeof call.id === "string" ? call.id : crypto.randomUUID(),
        ...(typeof call.id === "string" ? { nativeId: call.id } : {}),
        name: call.name,
        arguments: JSON.stringify(call.args),
      });
    } else if (typeof part.text === "string" && part.text && !part.thought) {
      output.push({
        type: "message",
        provider: "google",
        role: "assistant",
        content: [{ type: "output_text", text: part.text }],
      });
    }
  }
  if (output.length === 1)
    throw new Error("Vertex returned no usable response.");
  return { status: "completed", output, usage: record(payload.usageMetadata) };
}

async function tokenWithSignal(
  getToken: () => Promise<string | null>,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  let stop: () => void = () => {};
  const cancelled = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
  });
  try {
    return await Promise.race([getToken(), cancelled]);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

/** Native Vertex transport for the geospatial specialist. Uses existing ADC and
 * unchanged Google admission limits; it never retries a provider request. */
export function createVertexModelCall(
  project: string,
  dependencies: {
    request?: typeof fetch;
    getAccessToken?: () => Promise<string | null>;
    budget?: ModelBudget;
  } = {},
): ModelCall {
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project))
    throw new Error("Invalid Vertex project ID.");
  const auth = new GoogleAuth({
    scopes: ["https://www.googleapis.com/auth/cloud-platform"],
  });
  const getToken =
    dependencies.getAccessToken ??
    (async () => (await auth.getAccessToken()) ?? null);
  const request = budgetedModelFetch(
    "google",
    MODEL,
    `vertex:${project}`,
    dependencies.request ?? fetch,
    process.env,
    dependencies.budget,
  );
  return async (model, effort, body, signal) => {
    if (model !== MODEL) throw new Error("Unsupported geospatial model.");
    let token: string | null;
    try {
      token = await tokenWithSignal(getToken, signal);
    } catch (error) {
      if (signal.aborted) throw error;
      throw new Error("Vertex credentials unavailable.");
    }
    if (!token) throw new Error("Vertex credentials unavailable.");
    const format = record(record(body.text).format);
    const schema = record(format.schema);
    const { $schema: _schema, ...responseSchema } = schema;
    const declarations = Array.isArray(body.tools)
      ? body.tools.map(record).map((tool) => ({
          name: tool.name,
          description: tool.description,
          parametersJsonSchema: tool.parameters,
        }))
      : [];
    const choice = record(body.tool_choice);
    const response = await request(
      `https://aiplatform.googleapis.com/v1/projects/${project}/locations/global/publishers/google/models/${MODEL}:generateContent`,
      {
        method: "POST",
        redirect: "error",
        signal,
        headers: {
          authorization: `Bearer ${token}`,
          "x-goog-user-project": project,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          ...(typeof body.instructions === "string"
            ? { systemInstruction: { parts: [{ text: body.instructions }] } }
            : {}),
          contents: contentsFor(body.input),
          ...(declarations.length
            ? { tools: [{ functionDeclarations: declarations }] }
            : {}),
          ...(choice.type === "function"
            ? {
                toolConfig: {
                  functionCallingConfig: {
                    mode: "ANY",
                    allowedFunctionNames: [choice.name],
                  },
                },
              }
            : {}),
          generationConfig: {
            maxOutputTokens: 2048,
            thinkingConfig: {
              thinkingLevel:
                effort === "high"
                  ? "HIGH"
                  : effort === "medium"
                    ? "MEDIUM"
                    : "LOW",
            },
            ...(format.type === "json_schema"
              ? {
                  responseMimeType: "application/json",
                  responseJsonSchema: responseSchema,
                }
              : {}),
          },
        }),
      },
    ).catch((error: unknown) => {
      if (
        !signal.aborted &&
        error instanceof Error &&
        (/cuota|presupuesto de tokens|espera superaría/i.test(error.message) ||
          error.name === "TimeoutError")
      )
        throw new WorkflowWaiting(
          "Google model quota is busy; resume after the cooldown shown in Consumo.",
        );
      throw error;
    });
    if ([429, 502, 503, 504].includes(response.status))
      throw new WorkflowWaiting(
        `Google model temporarily unavailable (${response.status}); resume after its cooldown.`,
      );
    if (!response.ok)
      throw new Error(`Vertex model request failed (${response.status}).`);
    return normalize(record(await response.json()));
  };
}
