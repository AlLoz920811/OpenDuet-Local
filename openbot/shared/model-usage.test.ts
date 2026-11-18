import { expect, test } from "bun:test";
import {
  deploymentBudget,
  ModelBudget,
  modelBudgetPolicy,
  modelUsageSnapshots,
} from "./model-budget";
import { budgetedModelFetch } from "./model-fetch";
import { tokenUsage } from "./model-usage";

test("normalizes provider usage without counting cached or reasoning tokens twice", () => {
  expect(
    tokenUsage({ prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 }),
  ).toEqual({ input: 20, output: 10, total: 30 });
  expect(
    tokenUsage({
      input_tokens: 5,
      cache_creation_input_tokens: 6,
      cache_read_input_tokens: 9,
      output_tokens: 10,
    }),
  ).toEqual({ input: 20, output: 10, total: 30 });
  expect(
    tokenUsage({
      promptTokenCount: 20,
      candidatesTokenCount: 2,
      thoughtsTokenCount: 8,
      totalTokenCount: 30,
    }),
  ).toEqual({ input: 20, output: 10, total: 30 });
  expect(
    tokenUsage({ input_tokens: 20, output_tokens: 10, total_tokens: 30 }),
  ).toEqual({ input: 20, output: 10, total: 30 });
  expect(tokenUsage({ input_tokens: -1, output_tokens: 10 })).toBeUndefined();
  expect(tokenUsage(undefined)).toBeUndefined();
});

test("snapshot separates reservations from actual usage and expires the minute without resetting totals", async () => {
  let now = 1_000;
  const budget = new ModelBudget(modelBudgetPolicy("openai", {}), {
    now: () => now,
    wait: async (ms) => {
      now += ms;
    },
  });
  await budget.reserve(9_000);
  budget.recordUsage({ input_tokens: 100, output_tokens: 20 });
  budget.recordUsage(undefined);
  expect(budget.snapshot()).toMatchObject({
    reservedTokens: 9_000,
    requests: 1,
    reportedResponses: 1,
    unreportedResponses: 1,
    actual: { total: 120 },
    actualInMinute: { total: 120 },
  });
  now += 60_000;
  expect(budget.snapshot()).toMatchObject({
    reservedTokens: 0,
    requestsInMinute: 0,
    actual: { total: 120 },
    actualInMinute: { total: 0 },
    since: 1_000,
  });
});

test("queue countdown includes enough expired reservations and drops cancelled waiters", async () => {
  let now = 1_000;
  const controller = new AbortController();
  const budget = new ModelBudget(modelBudgetPolicy("openai", {}), {
    now: () => now,
    wait: (_ms, signal) =>
      new Promise((_resolve, reject) =>
        signal?.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        }),
      ),
  });
  await budget.reserve(10_000);
  now += 3_000;
  await budget.reserve(10_000);
  const pending = budget
    .reserve(18_000, controller.signal)
    .catch(() => "cancelled");
  await Promise.resolve();
  expect(budget.snapshot()).toMatchObject({
    queued: 1,
    readyAt: 64_000,
    reservedTokens: 20_000,
  });
  controller.abort();
  expect(await pending).toBe("cancelled");
  expect(budget.snapshot()).toMatchObject({ queued: 0, requests: 2 });
  budget.observe({ "retry-after": "90" }, 429);
  expect(budget.snapshot().readyAt).toBe(now + 90_000);
});

test("JSON instrumentation leaves response intact and excludes unsuccessful requests", async () => {
  let now = 0;
  const budget = new ModelBudget(modelBudgetPolicy("google", {}), {
    now: () => now,
    wait: async (ms) => {
      now += ms;
    },
  });
  const body = {
    usageMetadata: {
      promptTokenCount: 8,
      candidatesTokenCount: 2,
      totalTokenCount: 10,
    },
    result: "synthetic",
  };
  const request = budgetedModelFetch(
    "google",
    "test",
    "google",
    (async () => Response.json(body)) as unknown as typeof fetch,
    {},
    budget,
  );
  const response = await request("https://example.test", {
    body: JSON.stringify({ contents: [] }),
  });
  expect(await response.json()).toEqual(body);
  expect(budget.snapshot().actual.total).toBe(10);
  const failed = budgetedModelFetch(
    "google",
    "test",
    "google",
    (async () =>
      Response.json(body, { status: 429 })) as unknown as typeof fetch,
    {},
    budget,
  );
  await failed("https://example.test", { body: "{}" });
  expect(budget.snapshot().reportedResponses).toBe(1);
  expect(budget.snapshot().cooldownUntil).toBeGreaterThan(now);
});

test("registry exposes stable model identities without endpoint credentials", () => {
  const budget = deploymentBudget(
    "openai",
    "synthetic-test",
    "https://secret.example/path?key=hidden",
    {},
  );
  const snapshots = modelUsageSnapshots();
  expect(
    snapshots.find((entry) => entry.model === "synthetic-test")
      ?.tokensPerMinute,
  ).toBe(budget.policy.tokensPerMinute);
  expect(JSON.stringify(snapshots)).not.toContain("secret.example");
  expect(JSON.stringify(snapshots)).not.toContain("hidden");
});
