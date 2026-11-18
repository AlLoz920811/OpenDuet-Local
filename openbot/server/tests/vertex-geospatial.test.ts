import { expect, test } from "bun:test";
import { ModelBudget, modelBudgetPolicy } from "../../shared/model-budget";
import { WorkflowWaiting } from "../src/openduet/multiagent/contracts";
import { readinessTool, responseText } from "../src/openduet/multiagent/models";
import { createVertexModelCall } from "../src/openduet/multiagent/vertex-model";

const model = "gemini-3.8-flash";
const budget = () => {
  let now = 0;
  return new ModelBudget(modelBudgetPolicy("google", {}), {
    now: () => now,
    wait: async (ms, signal) => {
      signal?.throwIfAborted();
      now += ms;
    },
  });
};
test("Vertex preserves signed native tool turns, structured results and existing Google limits", async () => {
  const requests: {
    contents: unknown;
    tools: { functionDeclarations: { parametersJsonSchema: unknown }[] }[];
    generationConfig: {
      thinkingConfig: { thinkingLevel: string };
      responseMimeType?: string;
    };
  }[] = [];
  const signed = {
    role: "model",
    parts: [
      {
        functionCall: { name: "readiness_probe", args: { value: "READY" } },
        thoughtSignature: "opaque-signature",
      },
    ],
  };
  const limiter = budget();
  const call = createVertexModelCall("test-project", {
    budget: limiter,
    getAccessToken: async () => "test-token",
    request: (async (url, init) => {
      expect(String(url)).toContain(`/models/${model}:generateContent`);
      requests.push(JSON.parse(String(init?.body)));
      return Response.json({
        candidates: [
          {
            finishReason: "STOP",
            content:
              requests.length === 1
                ? signed
                : {
                    role: "model",
                    parts: [
                      { text: '{"text":"READY","evidence":[],"artifacts":[]}' },
                    ],
                  },
          },
        ],
        usageMetadata: {
          promptTokenCount: 100,
          candidatesTokenCount: 20,
          totalTokenCount: 120,
        },
      });
    }) as typeof fetch,
  });
  const first = await call(
    model,
    "low",
    {
      input: "Probe",
      tools: [readinessTool],
      tool_choice: { type: "function", name: "readiness_probe" },
    },
    AbortSignal.timeout(1000),
  );
  const fc = first.output!.find((item) => item.type === "function_call")!;
  const final = await call(
    model,
    "low",
    {
      input: [
        { role: "user", content: "Probe" },
        ...first.output!,
        { type: "function_call_output", call_id: fc.call_id, output: "READY" },
      ],
      text: { format: { type: "json_schema", schema: { type: "object" } } },
    },
    AbortSignal.timeout(1000),
  );
  expect(requests[1].contents).toEqual([
    { role: "user", parts: [{ text: "Probe" }] },
    signed,
    {
      role: "user",
      parts: [
        {
          functionResponse: {
            name: "readiness_probe",
            response: { result: "READY" },
          },
        },
      ],
    },
  ]);
  expect(
    requests[0].tools[0].functionDeclarations[0].parametersJsonSchema,
  ).toEqual(readinessTool.parameters);
  expect(requests[0].generationConfig.thinkingConfig.thinkingLevel).toBe("LOW");
  expect(requests[1].generationConfig.responseMimeType).toBe(
    "application/json",
  );
  expect(responseText(final)).toContain("READY");
  expect(limiter.policy.tokensPerMinute).toBe(24000);
  expect(limiter.policy.requestsPerMinute).toBe(20);
});

test("Vertex quota exhaustion pauses without replaying the provider call", async () => {
  let requests = 0;
  const call = createVertexModelCall("test-project", {
    budget: budget(),
    getAccessToken: async () => "test",
    request: (async () => {
      requests++;
      return new Response("private-provider-body", { status: 429 });
    }) as typeof fetch,
  });
  await expect(
    call(model, "low", { input: "probe" }, AbortSignal.timeout(1000)),
  ).rejects.toBeInstanceOf(WorkflowWaiting);
  expect(requests).toBe(1);
});

test("Vertex cancellation interrupts credential lookup without making a model request", async () => {
  let requests = 0;
  const controller = new AbortController();
  const call = createVertexModelCall("test-project", {
    budget: budget(),
    getAccessToken: () => new Promise(() => {}),
    request: (async () => {
      requests++;
      return Response.json({});
    }) as typeof fetch,
  });
  const pending = call(model, "low", { input: "probe" }, controller.signal);
  controller.abort(new Error("cancelled"));
  await expect(pending).rejects.toThrow("cancelled");
  expect(requests).toBe(0);
});

test("Vertex refuses unsupported models, unmatched outputs and incomplete generations", async () => {
  const call = createVertexModelCall("test-project", {
    budget: budget(),
    getAccessToken: async () => "test",
    request: (async () =>
      Response.json({
        candidates: [
          {
            finishReason: "MAX_TOKENS",
            content: { role: "model", parts: [{ text: "partial" }] },
          },
        ],
      })) as typeof fetch,
  });
  await expect(
    call("other", "low", { input: "probe" }, AbortSignal.timeout(1000)),
  ).rejects.toThrow("Unsupported");
  await expect(
    call(
      model,
      "low",
      {
        input: [
          { type: "function_call_output", call_id: "missing", output: "fake" },
        ],
      },
      AbortSignal.timeout(1000),
    ),
  ).rejects.toThrow("no matching");
  await expect(
    call(model, "low", { input: "probe" }, AbortSignal.timeout(1000)),
  ).rejects.toThrow("incomplete");
});
