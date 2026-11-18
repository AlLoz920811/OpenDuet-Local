import { expect, test } from "bun:test";
import {
  estimateTokens,
  ModelBudget,
  modelBudgetPolicy,
} from "../../shared/model-budget";
import { LOAD_TOOLS } from "../../shared/tool-catalog";
import {
  efficientModel,
  prepareModelCall,
} from "../src/agents/efficient-model";
import type { PlanLanguageModel } from "../src/agents/plan-model";

const makeBudget = () => {
  let now = 0;
  return new ModelBudget(modelBudgetPolicy("openai", {}), {
    now: () => now,
    wait: async (ms) => {
      now += ms;
    },
  });
};

test("Responses keeps optional tool fields optional and preserves explicit strict contracts", () => {
  const tools = [
    {
      type: "function" as const,
      name: "make_page",
      inputSchema: {
        type: "object",
        properties: { title: { type: "string" }, id: { type: "string" } },
        required: ["title"],
      },
    },
    {
      type: "function" as const,
      name: "strict_tool",
      inputSchema: { type: "object" },
      strict: true,
    },
  ];
  const original = structuredClone(tools);
  const result = prepareModelCall({ prompt: [], tools }, makeBudget());
  expect(result.tools?.[0]).toEqual({ ...tools[0], strict: false });
  expect(result.tools?.[1]).toBe(tools[1]);
  expect(tools).toEqual(original);
});

test("the expanded input budget admits the failing size without exceeding the process TPM", () => {
  const budget = new ModelBudget(
    modelBudgetPolicy("openai", {
      OPENDUET_OPENAI_TPM: "40000",
      OPENDUET_OPENAI_INPUT_TOKENS: "35904",
    }),
  );
  const prompt = [
    { role: "system" as const, content: "s".repeat(14_206 * 3) },
    {
      role: "user" as const,
      content: [{ type: "text" as const, text: "u".repeat(12_305 * 3) }],
    },
  ];
  const tools = [
    {
      type: "function" as const,
      name: "make_page",
      inputSchema: {},
      description: "d".repeat(6_000 * 3),
    },
  ];
  const prepared = prepareModelCall(
    { prompt, tools, maxOutputTokens: 4096 },
    budget,
  );
  expect(prepared.prompt).toEqual(prompt);
  const reserved =
    estimateTokens(prepared.prompt) +
    estimateTokens(prepared.tools) +
    128 +
    prepared.maxOutputTokens;
  expect(reserved).toBeGreaterThan(32_000 + 4096);
  expect(reserved).toBeLessThanOrEqual(40_000);
});

test("an operational prompt above the soft target retains the original Faro facts and recent exchanges within the hard quota", () => {
  const budget = new ModelBudget(modelBudgetPolicy("openai", {
    OPENDUET_OPENAI_TPM: "40000", OPENDUET_OPENAI_INPUT_TOKENS: "35904",
  }));
  const user = (text: string) => ({ role: "user" as const, content: [{ type: "text" as const, text }] });
  const first = user("El proyecto Faro empezó con 18 entregas puntuales de 24 pedidos.");
  const last = user("¿Cuál era la cifra inicial y cuál es ahora?");
  const recent = user("Se añadieron cuatro pedidos puntuales.");
  const original = [
    { role: "system" as const, content: "x".repeat(20_861 * 3) }, first,
    ...Array.from({length: 19}, (_, index) => user(`Turno ${index}: ${"f".repeat(900)}`)),
    recent, last,
  ];
  const prepared = prepareModelCall({ prompt: original }, budget);
  expect(prepared.prompt).toContain(first);
  expect(prepared.prompt).toContain(recent);
  expect(prepared.prompt.at(-1)).toBe(last);
  expect(prepared.prompt.length).toBeLessThan(original.length);
  expect(estimateTokens(prepared.prompt) + prepared.maxOutputTokens + 128).toBeLessThan(40_000);
});

test("tool selection is derived per turn, so simultaneous conversations cannot share selections", () => {
  const tools = [
    LOAD_TOOLS,
    ...Array.from({ length: 15 }, (_, i) => `tool_${i}`),
  ].map((name) => ({
    type: "function" as const,
    name,
    description: "Contract ".repeat(200),
    inputSchema: { type: "object" },
  }));
  const prompt: Parameters<PlanLanguageModel["doStream"]>[0]["prompt"] = [
    { role: "user", content: [{ type: "text", text: "Do work" }] },
    {
      role: "assistant",
      content: [
        {
          type: "tool-call",
          toolCallId: "load",
          toolName: LOAD_TOOLS,
          input: '{"names":["tool_3"]}',
        },
      ],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "load",
          toolName: LOAD_TOOLS,
          output: { type: "text", value: "Loaded" },
        },
      ],
    },
  ];
  expect(
    prepareModelCall({ tools, prompt }, makeBudget()).tools?.map(
      (tool) => tool.name,
    ),
  ).toEqual([LOAD_TOOLS, "tool_3"]);
  expect(
    prepareModelCall(
      {
        tools,
        prompt: [
          ...prompt,
          {
            role: "user",
            content: [{ type: "text", text: "A different task" }],
          },
        ],
      },
      makeBudget(),
    ).tools?.map((tool) => tool.name),
  ).toEqual([LOAD_TOOLS]);
});

test("streaming keeps tool arguments, abort signals, provider options and chunks intact", async () => {
  let received: Parameters<PlanLanguageModel["doStream"]>[0] | undefined;
  const source = new ReadableStream({
    start(controller) {
      controller.close();
    },
  });
  const inner: PlanLanguageModel = {
    specificationVersion: "v3",
    provider: "test",
    modelId: "test",
    supportedUrls: {},
    doGenerate: async () => {
      throw new Error("Unexpected non-streaming call");
    },
    doStream: async (options) => {
      received = options;
      return { stream: source };
    },
  };
  const abortSignal = new AbortController().signal;
  const model = efficientModel(
    inner,
    "openai",
    "test",
    undefined,
    makeBudget(),
  );
  const result = await model.doStream({
    prompt: [{ role: "user", content: [{ type: "text", text: "Hello" }] }],
    abortSignal,
    maxOutputTokens: 1536,
    providerOptions: { openai: { reasoningEffort: "high" } },
  });
  expect(await Array.fromAsync(result.stream)).toEqual([]);
  expect(received?.abortSignal).toBe(abortSignal);
  expect(received?.maxOutputTokens).toBe(1536);
  expect(received?.providerOptions).toEqual({
    openai: { reasoningEffort: "high" },
  });
});

test("selected skill schemas are callable immediately and lazy discovery can switch them", () => {
  const tools = [
    LOAD_TOOLS,
    "route",
    "weather",
    ...Array.from({ length: 15 }, (_, i) => `other_${i}`),
  ].map((name) => ({
    type: "function" as const,
    name,
    description: "Contract ".repeat(200),
    inputSchema: { type: "object" },
  }));
  const prompt: Parameters<PlanLanguageModel["doStream"]>[0]["prompt"] = [
    { role: "user", content: [{ type: "text", text: "Route now" }] },
  ];
  const names = (p: typeof prompt, initial: string[]) =>
    prepareModelCall({ tools, prompt: p }, makeBudget(), initial).tools?.map(
      (t) => t.name,
    );
  expect(names(prompt, ["route", "not_granted"])).toEqual([
    LOAD_TOOLS,
    "route",
  ]);
  const switched: typeof prompt = [
    ...prompt,
    {
      role: "assistant",
      content: [
        {
          type: "tool-call",
          toolCallId: "load",
          toolName: LOAD_TOOLS,
          input: { names: ["weather"] },
        },
      ],
    },
  ];
  expect(names(switched, ["route"])).toEqual([LOAD_TOOLS, "weather"]);
  expect(
    names(
      [
        ...switched,
        { role: "user", content: [{ type: "text", text: "New task" }] },
      ],
      [],
    ),
  ).toEqual([LOAD_TOOLS]);
});

test("history leaves room for two model steps without changing the TPM ceiling or stored messages", () => {
  const budget = new ModelBudget(
    modelBudgetPolicy("openai", {
      OPENDUET_OPENAI_TPM: "40000",
      OPENDUET_OPENAI_INPUT_TOKENS: "35904",
    }),
  );
  const prompt: Parameters<PlanLanguageModel["doStream"]>[0]["prompt"] = [
    { role: "system", content: "Standing instructions" },
    { role: "user", content: [{ type: "text", text: "Earlier task" }] },
    {
      role: "assistant",
      content: [{ type: "text", text: "large old result ".repeat(5000) }],
    },
    {
      role: "user",
      content: [{ type: "text", text: "Current route request" }],
    },
  ];
  const original = structuredClone(prompt);
  const prepared = prepareModelCall({ prompt, maxOutputTokens: 2048 }, budget);
  expect(
    estimateTokens(prepared.prompt) + prepared.maxOutputTokens + 128,
  ).toBeLessThan(20000);
  expect(prepared.prompt.at(-1)).toEqual(prompt.at(-1));
  expect(
    prepared.prompt.some(
      (m) => m.role === "system" && m.content === "Standing instructions",
    ),
  ).toBe(true);
  expect(prompt).toEqual(original);
  expect(budget.policy.tokensPerMinute).toBe(40000);
});

test("stream usage is counted once without changing chunks, and cancellation reaches the provider", async () => {
  const budget = makeBudget();
  const usage = {
    inputTokens: { total: 120, noCache: 20, cacheRead: 100, cacheWrite: 0 },
    outputTokens: { total: 30, text: 10, reasoning: 20 },
  };
  type Part =
    Awaited<
      ReturnType<PlanLanguageModel["doStream"]>
    >["stream"] extends ReadableStream<infer T>
      ? T
      : never;
  const chunks: Part[] = [
    { type: "text-start", id: "1" },
    { type: "text-delta", id: "1", delta: "Hola" },
    { type: "text-end", id: "1" },
    { type: "finish", usage, finishReason: { unified: "stop", raw: "stop" } },
  ];
  const inner: PlanLanguageModel = {
    specificationVersion: "v3",
    provider: "test",
    modelId: "test",
    supportedUrls: {},
    doGenerate: async () => {
      throw new Error("Unexpected");
    },
    doStream: async () => ({
      stream: new ReadableStream<Part>({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(chunk);
          controller.close();
        },
      }),
    }),
  };
  const model = efficientModel(inner, "openai", "test", undefined, budget);
  const result = await model.doStream({ prompt: [] });
  expect(budget.snapshot().reportedResponses).toBe(0);
  expect(await Array.fromAsync(result.stream)).toEqual(chunks);
  expect(budget.snapshot().actual).toEqual({
    input: 120,
    output: 30,
    total: 150,
  });
  expect(budget.snapshot().reportedResponses).toBe(1);
  let cancelled = false;
  inner.doStream = async () => ({
    stream: new ReadableStream({
      cancel() {
        cancelled = true;
      },
    }),
  });
  const interrupted = await model.doStream({ prompt: [] });
  await interrupted.stream.cancel();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(cancelled).toBe(true);
  expect(budget.snapshot().reportedResponses).toBe(1);
});

test("old large turns are omitted in both paths, while current tool calls and AGENTS instructions survive", () => {
  const prompt: Parameters<PlanLanguageModel["doStream"]>[0]["prompt"] = [
    { role: "system", content: "Always inspect AGENTS.md before editing." },
    { role: "user", content: [{ type: "text", text: "Old request" }] },
    {
      role: "assistant",
      content: [{ type: "text", text: "x".repeat(90_000) }],
    },
    { role: "user", content: [{ type: "text", text: "Edit this project" }] },
    {
      role: "assistant",
      content: [
        {
          type: "tool-call",
          toolCallId: "guide",
          toolName: "computer_project_instructions",
          input: "{}",
        },
      ],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "guide",
          toolName: "computer_project_instructions",
          output: {
            type: "text",
            value: "AGENTS.md: use tests before changing code; revision:abc",
          },
        },
      ],
    },
  ];
  const prepared = prepareModelCall(
    { prompt, maxOutputTokens: 99_999 },
    makeBudget(),
  );
  expect(prepared.prompt).toEqual([
    { role: "system", content: expect.stringContaining("omitted") },
    prompt[0],
    ...prompt.slice(3),
  ]);
  expect(prepared.maxOutputTokens).toBe(4096);
  expect(prompt).toHaveLength(6);
});

test("a provider failure or partial stream never replays an agent operation", async () => {
  let calls = 0;
  const failure = Object.assign(new Error("rate limited"), {
    statusCode: 429,
    responseHeaders: { "retry-after": "2" },
  });
  const inner: PlanLanguageModel = {
    specificationVersion: "v3",
    provider: "test",
    modelId: "test",
    supportedUrls: {},
    doGenerate: async () => {
      calls++;
      throw failure;
    },
    doStream: async () => {
      calls++;
      return {
        stream: new ReadableStream({
          start(controller) {
            controller.error(failure);
          },
        }),
      };
    },
  };
  const model = efficientModel(
    inner,
    "openai",
    "test",
    undefined,
    makeBudget(),
  );
  const options = { prompt: [{ role: "system" as const, content: "test" }] };
  await expect(model.doGenerate(options)).rejects.toBe(failure);
  const streamed = await model.doStream(options);
  await expect(streamed.stream.getReader().read()).rejects.toBe(failure);
  expect(calls).toBe(2);
});

test("a current oversized prompt is rejected locally instead of retrying an impossible request", async () => {
  expect(() =>
    prepareModelCall(
      {
        prompt: [
          {
            role: "user",
            content: [{ type: "text", text: "x".repeat(90_000) }],
          },
        ],
      },
      makeBudget(),
    ),
  ).toThrow("turno actual");
});
