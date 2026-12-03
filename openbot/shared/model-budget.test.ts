import { describe, expect, test } from "bun:test";
import {
  deploymentBudget,
  estimateTokens,
  fitHistory,
  ModelBudget,
  modelBudgetPolicy,
  retryAfterMs,
} from "./model-budget";
import { budgetedModelFetch, ModelInputBudgetError } from "./model-fetch";

test("la representación visual de Vertex conserva el presupuesto de imagen y contabiliza el texto", () => {
  const image = {inlineData: {mimeType:"image/jpeg",data:"A".repeat(96000)}};
  const tokens = estimateTokens(image);
  expect(tokens).toBeGreaterThanOrEqual(4096);
  expect(tokens).toBeLessThan(4200);
  expect(estimateTokens({ ...image, text:"a".repeat(6000) })).toBeGreaterThan(tokens+1900);
  expect(estimateTokens({inlineData:{mimeType:"text/plain",data:"A".repeat(96000)}})).toBeGreaterThan(30000);
});

function fakeBudget(
  overrides: Partial<ReturnType<typeof modelBudgetPolicy>> = {},
) {
  let time = 0;
  const waits: number[] = [];
  const budget = new ModelBudget(
    { ...modelBudgetPolicy("openai", {}), ...overrides },
    {
      now: () => time,
      wait: async (ms, signal) => {
        signal?.throwIfAborted();
        waits.push(ms);
        time += ms;
      },
    },
  );
  return { budget, waits, now: () => time };
}

describe("model token admission", () => {
  test("zero wait limit queues across several minute windows instead of failing", async () => {
    expect(
      modelBudgetPolicy("openai", { OPENDUET_MODEL_MAX_WAIT_MS: "0" })
        .maxWaitMs,
    ).toBe(0);
    const { budget, now } = fakeBudget({ maxWaitMs: 0 });
    await Promise.all(Array.from({ length: 5 }, () => budget.reserve(20_000)));
    expect(now()).toBe(240_000);
    expect(budget.snapshot().requests).toBe(5);
    expect(budget.snapshot().queued).toBe(0);
  });

  test("unlimited quota waiting still cancels without admitting a model call", async () => {
    let waiting!: () => void;
    const started = new Promise<void>((resolve) => {
      waiting = resolve;
    });
    const controller = new AbortController();
    const budget = new ModelBudget(
      { ...modelBudgetPolicy("openai", {}), maxWaitMs: 0 },
      {
        now: () => 0,
        wait: (_ms, signal) =>
          new Promise((_resolve, reject) => {
            signal!.addEventListener("abort", () => reject(signal!.reason), {
              once: true,
            });
            waiting();
          }),
      },
    );
    await budget.reserve(20_000);
    const pending = budget.reserve(20_000, controller.signal);
    await started;
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(budget.snapshot().requests).toBe(1);
    expect(budget.snapshot().queued).toBe(0);
  });

  test("shared coordinator and programmer cannot spend the same minute twice", async () => {
    const { budget, now } = fakeBudget();
    const admitted: number[] = [];
    await Promise.all(
      [14_000, 14_000, 1_000].map(async (tokens) => {
        await budget.reserve(tokens);
        admitted.push(now());
      }),
    );
    expect(admitted[0]).toBe(0);
    expect(admitted[1]).toBe(60_000);
    expect(admitted[2]).toBe(63_000);
  });

  test("small calls are paced even below TPM", async () => {
    const { budget, waits } = fakeBudget();
    await budget.reserve(10);
    await budget.reserve(10);
    expect(waits).toEqual([3_000]);
  });

  test("429 cooldown honors the longer millisecond or HTTP retry header", async () => {
    const { budget, waits } = fakeBudget({ maxWaitMs: 180_000 });
    budget.observe({ "Retry-After": "2", "retry-after-ms": "75000" }, 429);
    await budget.reserve(100);
    expect(waits).toEqual([75_000]);
    expect(
      retryAfterMs({ "retry-after": "Thu, 01 Jan 1970 00:01:00 GMT" }, 1_000),
    ).toBe(59_000);
  });

  test("agent admission can switch providers during a provider quota cooldown", async () => {
    const { budget, waits } = fakeBudget({ maxWaitMs: 0 });
    budget.observe({ "retry-after": "75" }, 429);
    await expect(budget.reserve(100, undefined, true)).rejects.toMatchObject({ statusCode: 429 });
    expect(waits).toEqual([]);
    await budget.reserve(100);
    expect(waits).toEqual([75_000]);
  });

  test("failed attempts still consume quota and missing retry headers cannot cause a retry storm", async () => {
    const { budget, now } = fakeBudget();
    await budget.reserve(15_000);
    budget.observe(undefined, 429);
    await budget.reserve(15_000);
    expect(now()).toBe(60_000);
  });

  test("provider quota headers lower the local ceiling", async () => {
    const { budget } = fakeBudget();
    budget.observe({ "x-ratelimit-limit-tokens": "10000" });
    await expect(budget.reserve(8_001)).rejects.toThrow("presupuesto");
  });

  test("oversized calls and excessive wait fail before reaching a model", async () => {
    const { budget } = fakeBudget({ maxWaitMs: 1_000 });
    await expect(budget.reserve(25_000)).rejects.toThrow("presupuesto");
    await budget.reserve(100);
    await expect(budget.reserve(100)).rejects.toThrow("espera");
  });

  test("a cancelled queued call returns promptly without breaking FIFO or spending quota", async () => {
    let time = 0;
    let release!: () => void;
    const budget = new ModelBudget(modelBudgetPolicy("openai", {}), {
      now: () => time,
      wait: async (ms) => {
        await new Promise<void>((r) => {
          release = r;
        });
        time += ms;
      },
    });
    await budget.reserve(15_000);
    const first = budget.reserve(15_000);
    await new Promise((r) => setTimeout(r, 0));
    const controller = new AbortController();
    const cancelled = budget.reserve(15_000, controller.signal);
    controller.abort();
    await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
    release();
    await first;
  });

  test("provider policies are configurable and deployment identities share only their own bucket", () => {
    const env = { OPENDUET_MODEL_TPM: "24000", OPENDUET_GOOGLE_TPM: "50000" };
    expect(modelBudgetPolicy("google", env).tokensPerMinute).toBe(50_000);
    expect(modelBudgetPolicy("anthropic", env).tokensPerMinute).toBe(24_000);
    expect(
      modelBudgetPolicy("google", {
        OPENDUET_GOOGLE_TPM: "",
        OPENDUET_MODEL_TPM: "42000",
      }).tokensPerMinute,
    ).toBe(42_000);
    expect(deploymentBudget("openai", "sol", "https://host/v1/", env)).toBe(
      deploymentBudget("openai", "sol", "https://host/v1", env),
    );
    expect(deploymentBudget("openai", "sol", "https://host/v1", env)).not.toBe(
      deploymentBudget("google", "argon", "vertex:project", env),
    );
    expect(() =>
      modelBudgetPolicy("openai", { OPENDUET_MODEL_TPM: "-1" }),
    ).toThrow();
    expect(() =>
      modelBudgetPolicy("openai", { OPENDUET_MODEL_TPM: "4000" }),
    ).toThrow();
  });
});

test("compaction retains instructions and the complete current turn while preserving storage", () => {
  const messages = [
    { role: "system", text: "Safety" },
    { role: "user", text: "Project" },
    { role: "assistant", text: "computer_project_instructions" },
    { role: "tool", text: "AGENTS.md directives" },
    { role: "user", text: "Old" },
    { role: "assistant", text: "old-call" },
    { role: "tool", text: "large old result" },
    { role: "user", text: "Current" },
    { role: "assistant", text: "new-call" },
    { role: "tool", text: "new-result" },
  ];
  const original = structuredClone(messages);
  const result = fitHistory({
    messages,
    role: (m) => m.role,
    cost: () => 100,
    instructions: (m) => m.text === "computer_project_instructions",
    budget: 700,
    overhead: 0,
  });
  expect(result.messages.map((m) => m.text)).toEqual([
    "Safety",
    "Project",
    "computer_project_instructions",
    "AGENTS.md directives",
    "Current",
    "new-call",
    "new-result",
  ]);
  expect(result.omittedTurns).toBe(1);
  expect(messages).toEqual(original);
  expect(() =>
    fitHistory({
      messages: messages.slice(-3),
      role: (m) => m.role,
      cost: () => 100,
      budget: 250,
      overhead: 0,
    }),
  ).toThrow("turno actual");
});

test("estimates handle non-Latin text and binary media without serializing bytes", () => {
  expect(estimateTokens("中文")).toBeGreaterThan(estimateTokens("ab"));
  expect(estimateTokens(new Uint8Array(1_000_000))).toBe(4096);
  const jpg = "A".repeat(153460);
  const file = { type: "file", mediaType: "image/jpeg", data: jpg };
  const image = { type: "image", source: { type: "data", value: jpg, mimeType: "image/jpeg" } };
  for (const part of [file, image]) {
    expect(estimateTokens(part)).toBeGreaterThanOrEqual(4096);
    expect(estimateTokens(part)).toBeLessThan(4200);
    expect(estimateTokens([part, part, {type:"text",text:"Describe ambas"}])).toBeGreaterThan(8192);
  }
  expect(estimateTokens({ type: "text", text: jpg })).toBeGreaterThan(50_000);
});

describe("soft history budget", () => {
  test("removes complete older tool turns below the hard limit without modifying storage", () => {
    const messages = [
      { role: "system", text: "Safety" },
      { role: "user", text: "Old" },
      { role: "assistant", text: "old-call" },
      { role: "tool", text: "old-result" },
      { role: "user", text: "Recent" },
      { role: "assistant", text: "recent-call" },
      { role: "tool", text: "recent-result" },
      { role: "user", text: "Current" },
      { role: "assistant", text: "current-call" },
      { role: "tool", text: "current-result" },
    ];
    const original = structuredClone(messages);
    const result = fitHistory({
      messages,
      role: (message) => message.role,
      cost: () => 100,
      budget: 1_200,
      softBudget: 750,
      overhead: 50,
    });

    expect(result.messages.map((message) => message.text)).toEqual([
      "Safety",
      "Recent",
      "recent-call",
      "recent-result",
      "Current",
      "current-call",
      "current-result",
    ]);
    expect(result.inputTokens).toBe(750);
    expect(result.omittedTurns).toBe(1);
    expect(messages).toEqual(original);
  });

  test("keeps standing and project instructions and the full current turn above the soft target", () => {
    const messages = [
      { role: "system", text: "Safety" },
      { role: "developer", text: "Standing instructions" },
      { role: "user", text: "Project" },
      { role: "assistant", text: "computer_project_instructions" },
      { role: "tool", text: "AGENTS.md directives" },
      { role: "user", text: "Old" },
      { role: "assistant", text: "Old answer" },
      { role: "user", text: "Current" },
      { role: "assistant", text: "current-call" },
      { role: "tool", text: "current-result" },
    ];
    const result = fitHistory({
      messages,
      role: (message) => message.role,
      cost: () => 100,
      instructions: (message) =>
        message.text === "computer_project_instructions",
      budget: 900,
      softBudget: 400,
      overhead: 50,
    });

    expect(result.messages.map((message) => message.text)).toEqual([
      "Safety",
      "Standing instructions",
      "Project",
      "computer_project_instructions",
      "AGENTS.md directives",
      "Current",
      "current-call",
      "current-result",
    ]);
    expect(result.inputTokens).toBe(850);
    expect(result.omittedTurns).toBe(1);
  });

  test("still rejects a required current turn exceeding the hard budget", () => {
    expect(() =>
      fitHistory({
        messages: [
          { role: "system" },
          { role: "user" },
          { role: "assistant" },
          { role: "tool" },
        ],
        role: (message) => message.role,
        cost: () => 100,
        budget: 350,
        softBudget: 200,
        overhead: 0,
      }),
    ).toThrow("turno actual");
  });

  test("a soft target larger than the hard budget cannot expand admission", () => {
    const result = fitHistory({
      messages: [{ role: "user" }, { role: "assistant" }, { role: "user" }],
      role: (message) => message.role,
      cost: () => 100,
      budget: 200,
      softBudget: 500,
      overhead: 0,
    });
    expect(result.messages).toEqual([{ role: "user" }]);
    expect(result.inputTokens).toBe(100);
    expect(result.omittedTurns).toBe(1);
  });
});

test.each(["openai", "anthropic", "google"])(
  "direct %s calls cap output and never retry a provider operation",
  async (provider) => {
    const { budget } = fakeBudget({ outputTokens: 1024 });
    let calls = 0;
    let sent: Record<string, unknown> = {};
    const request = budgetedModelFetch(
      provider,
      "test",
      "test",
      (async (_, init) => {
        calls++;
        sent = JSON.parse(init!.body as string);
        return new Response(null, { status: 429 });
      }) as typeof fetch,
      {},
      budget,
    );
    const payload =
      provider === "google"
        ? { generationConfig: { maxOutputTokens: 8000 } }
        : provider === "anthropic"
          ? { max_tokens: 8000 }
          : { max_completion_tokens: 8000 };
    const response = await request("https://example.test", {
      method: "POST",
      body: JSON.stringify({
        ...payload,
        messages: [{ role: "user", content: "Hello" }],
      }),
    });
    expect(response.status).toBe(429);
    expect(calls).toBe(1);
    expect(JSON.stringify(sent)).toContain("1024");
  },
);

test("oversized direct input reports only numeric diagnostics before quota or provider use", async () => {
  const { budget } = fakeBudget({ inputTokens: 300 });
  let providerCalls = 0;
  const request = budgetedModelFetch(
    "openai",
    "synthetic",
    "synthetic",
    Object.assign(
      async () => {
        providerCalls++;
        return new Response();
      },
      { preconnect: fetch.preconnect },
    ),
    {},
    budget,
  );
  const body = JSON.stringify({
    messages: [
      { role: "user", content: "private-synthetic-content".repeat(300) },
    ],
    max_output_tokens: 1024,
  });
  let failure: unknown;
  try {
    await request("https://synthetic.example.test", { method: "POST", body });
  } catch (error) {
    failure = error;
  }
  expect(failure).toBeInstanceOf(ModelInputBudgetError);
  const error = failure as ModelInputBudgetError;
  expect(error.estimatedInputTokens).toBeGreaterThan(300);
  expect(error.inputTokenLimit).toBe(300);
  expect(error.message).toContain("antes de reintentar");
  expect(error.message).not.toContain("private-synthetic-content");
  expect(budget.snapshot().requestBreakdown?.currentTurn).toBeGreaterThan(300);
  expect(budget.snapshot().requestBreakdown?.outputReserve).toBe(1024);
  expect(JSON.stringify(budget.snapshot())).not.toContain("private-synthetic-content");
  expect(providerCalls).toBe(0);
  expect(budget.snapshot().requests).toBe(0);
  expect(budget.snapshot().queued).toBe(0);
});
