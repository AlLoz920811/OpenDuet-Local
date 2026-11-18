import { expect, test } from "bun:test";
import {
  estimateCatalogCost,
  estimateUsageCost,
  modelPrice,
} from "./model-pricing";
import {
  type ModelUsage,
  summarizeUsage,
  type UsageCatalogModel,
} from "./model-usage";

function measurement(overrides: Partial<ModelUsage> = {}) {
  return {
    sourceId: "server",
    label: "Servidor",
    snapshot: {
      id: "1",
      provider: "openai",
      model: "gpt-6.1-sol",
      since: 1,
      sampledAt: 100,
      tokensPerMinute: 40_000,
      requestsPerMinute: 40,
      reservedTokens: 30_000,
      requestsInMinute: 1,
      requests: 1,
      queued: 0,
      readyAt: 0,
      cooldownUntil: 0,
      reportedResponses: 1,
      unreportedResponses: 0,
      actual: { input: 1_000_000, output: 2_000_000, total: 3_000_000 },
      actualInMinute: { input: 0, output: 0, total: 0 },
      ...overrides,
    },
  };
}

const sol = modelPrice("openai", "gpt-6.1-sol");

test("cost uses separate input/output prices per million, never quota or total tokens", () => {
  const cost = estimateUsageCost([measurement()], sol);
  expect(cost).toEqual({
    inputUsd: 2,
    outputUsd: 20,
    totalUsd: 22,
    partial: false,
  });
  expect(
    estimateUsageCost(
      [measurement({ actual: { input: 1, output: 2, total: 999_999 } })],
      sol,
    ).totalUsd,
  ).toBeCloseTo(0.000022, 12);
});

test("each independent source is charged once even with the same process-local id", () => {
  const remote = { ...measurement(), sourceId: "agent", label: "Agente" };
  expect(estimateUsageCost([measurement(), remote], sol).totalUsd).toBe(44);
});

test("unknown measurements are not free, while measured inactivity and measured zero are zero", () => {
  const unknown = { sourceId: "agent", label: "Agente", snapshot: null };
  expect(estimateUsageCost([unknown], sol).totalUsd).toBeNull();
  expect(estimateUsageCost([], sol).totalUsd).toBeNull();
  const idle = measurement({
    requests: 0,
    reportedResponses: 0,
    actual: { input: 0, output: 0, total: 0 },
  });
  expect(estimateUsageCost([idle], sol)).toEqual({
    inputUsd: 0,
    outputUsd: 0,
    totalUsd: 0,
    partial: false,
  });
  expect(estimateUsageCost([measurement(), unknown], sol)).toEqual({
    inputUsd: 2,
    outputUsd: 20,
    totalUsd: 22,
    partial: true,
  });
  expect(
    estimateUsageCost([measurement({ unreportedResponses: 1 })], sol).partial,
  ).toBe(true);
  expect(
    estimateUsageCost([measurement({ reportedResponses: 0 })], sol).totalUsd,
  ).toBeNull();
});

test("rates require an exact provider and model; unknown models do not inherit a price", () => {
  expect(modelPrice("openai", "gpt-6.1-sol-unknown")).toBeNull();
  expect(modelPrice("google", "gpt-6.1-sol")).toBeNull();
  expect(estimateUsageCost([measurement()], null).totalUsd).toBeNull();
});

test("the general total sums unrounded model estimates and flags excluded costs", () => {
  const model: UsageCatalogModel = {
    id: "openai/gpt-6.1-sol",
    provider: "openai",
    model: "gpt-6.1-sol",
    roles: ["Multiagente: orchestrator"],
    status: "active",
    measurements: [measurement({ actual: { input: 3, output: 0, total: 3 } })],
  };
  const terra = {
    ...model,
    id: "openai/gpt-6.1-terra",
    model: "gpt-6.1-terra",
  };
  expect(estimateCatalogCost([model, terra]).totalUsd).toBeCloseTo(
    0.000009,
    12,
  );
  expect(estimateCatalogCost([model, { ...terra, model: "unpriced" }])).toEqual(
    {
      totalUsd: 0.000006,
      inputUsd: 0.000006,
      outputUsd: 0,
      partial: true,
      estimatedModels: 1,
      totalModels: 2,
    },
  );
  expect(estimateCatalogCost([]).totalUsd).toBeNull();
});

test("architecture rates include the current and previous Foundry deployments", () => {
  expect(sol?.inputPerMillion).toBe(2);
  expect(sol?.outputPerMillion).toBe(10);
  expect(modelPrice("openai", "gpt-6-astra")?.outputPerMillion).toBe(50);
  expect(modelPrice("openai", "gpt-6.2-astra")).toMatchObject({
    inputPerMillion: 8,
    outputPerMillion: 40,
    basis: "Azure Global Standard · contexto corto",
  });
  expect(modelPrice("openai", "gpt-6.2-sol")).toMatchObject({
    inputPerMillion: 2,
    outputPerMillion: 10,
  });
  expect(modelPrice("openai", "gpt-6-luna")?.inputPerMillion).toBe(0.1);
  expect(modelPrice("openai", "gpt-6.1-terra")?.outputPerMillion).toBe(5);
  const argon = modelPrice("google", "gemini-4-argon");
  expect(argon?.inputPerMillion).toBe(4);
  expect(argon?.outputPerMillion).toBe(20);
  expect(argon?.source).toBe("https://cloud.google.com/model-garden/pricing");
});

test("tokens and spend share the same measured period and distinguish idle from unreported usage", () => {
  const idle = measurement({
    requests: 0,
    reportedResponses: 0,
    actual: { input: 0, output: 0, total: 0 },
  });
  expect(summarizeUsage([idle]).tokens).toEqual({
    input: 0,
    output: 0,
    total: 0,
  });
  expect(estimateUsageCost([idle], sol).totalUsd).toBe(0);
  const unknown = measurement({ reportedResponses: 0, unreportedResponses: 1 });
  expect(summarizeUsage([unknown]).tokens).toBeNull();
  expect(estimateUsageCost([unknown], sol).totalUsd).toBeNull();
  const combined = [measurement(), unknown];
  expect(summarizeUsage(combined).tokens?.total).toBe(3_000_000);
  expect(summarizeUsage(combined).partial).toBe(true);
  expect(estimateUsageCost(combined, sol).totalUsd).toBe(22);
  const restarted = measurement({
    since: 200,
    sampledAt: 250,
    actual: { input: 100, output: 10, total: 110 },
  });
  expect(summarizeUsage([restarted]).tokens?.total).toBe(110);
  expect(estimateUsageCost([restarted], sol).totalUsd).toBeCloseTo(0.0003, 12);
});
