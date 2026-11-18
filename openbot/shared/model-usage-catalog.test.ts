import { expect, test } from "bun:test";
import { ModelBudget, modelBudgetPolicy } from "./model-budget";
import type { ModelUsage, UsageSource } from "./model-usage";
import {
  architectureUsageCatalog,
  buildUsageCatalog,
  shippedModelCatalog,
} from "./model-usage-catalog";

const snapshot = (model = "test"): ModelUsage => ({
  ...new ModelBudget(modelBudgetPolicy("openai", {})).snapshot(),
  id: "1",
  provider: "openai",
  model,
});
const source = (models: ModelUsage[], available = true): UsageSource => ({
  id: "server",
  label: "Servidor",
  available,
  models,
});

test("architecture scope follows runtime roles, deduplicates shared models and preserves usage and independent budgets", () => {
  const first = {
    ...snapshot("current"),
    requests: 4,
    queued: 1,
    reportedResponses: 4,
    readyAt: 5000,
  };
  const second = {
    ...snapshot("current"),
    id: "other-deployment",
    requests: 2,
    tokensPerMinute: 48_000,
  };
  const catalog = buildUsageCatalog(
    [source([first, second, snapshot("unrelated")])],
    [
      ...shippedModelCatalog(),
      { provider: "openai", model: "current", role: "Principal" },
      {
        provider: "openai",
        model: "current",
        role: "Multiagente: orchestrator",
        sourceId: "server",
      },
      {
        provider: "openai",
        model: "current",
        role: "Multiagente: developer",
        sourceId: "server",
      },
      {
        provider: "openai",
        model: "new-selection",
        role: "Multiagente: memory",
      },
      { provider: "google", model: "current", role: "Voz" },
    ],
  );
  const result = architectureUsageCatalog({
    sampledAt: 1,
    sources: [],
    catalog,
  });
  expect(result.map((entry) => entry.id)).toEqual([
    "openai/current",
    "openai/new-selection",
  ]);
  expect(result[0].roles).toEqual([
    "Multiagente: orchestrator",
    "Multiagente: developer",
  ]);
  expect(result[0].measurements.map((item) => item.snapshot)).toEqual([
    first,
    second,
  ]);
  expect(result[1].status).toBe("unused");
  expect(
    catalog.find((entry) => entry.id === "openai/current")?.roles,
  ).toContain("Principal");
  expect(
    architectureUsageCatalog({ sampledAt: 1, sources: [source([first])] }),
  ).toEqual([]);
});

test("all shipped models appear before first use without invented telemetry or duplicate harness defaults", () => {
  const definitions = shippedModelCatalog();
  const catalog = buildUsageCatalog([], definitions);
  expect(catalog).toHaveLength(
    new Set(definitions.map((entry) => `${entry.provider}/${entry.model}`))
      .size,
  );
  for (const definition of definitions)
    expect(
      catalog.some(
        (entry) =>
          entry.model === definition.model &&
          entry.provider === definition.provider,
      ),
    ).toBe(true);
  expect(
    catalog.every(
      (entry) => entry.status === "unused" && entry.measurements.length === 0,
    ),
  ).toBe(true);
});

test("live models join the catalogue, unused models stay visible and providers remain distinct", () => {
  const measured = { ...snapshot(), requests: 2, reportedResponses: 2 };
  const definitions = [
    {
      provider: "openai",
      model: "test",
      role: "Principal",
      sourceId: "server",
    },
    { provider: "openai", model: "unused", role: "Referencia" },
    { provider: "google", model: "test", role: "Referencia" },
  ];
  const catalog = buildUsageCatalog(
    [source([measured, snapshot("zero"), snapshot("discovered")])],
    definitions,
  );
  expect(catalog).toHaveLength(5);
  expect(catalog.find((entry) => entry.id === "openai/test")).toMatchObject({
    status: "active",
    roles: ["Principal"],
    measurements: [{ sourceId: "server", snapshot: measured }],
  });
  expect(catalog.find((entry) => entry.id === "google/test")?.status).toBe(
    "unused",
  );
  expect(catalog.find((entry) => entry.model === "zero")?.status).toBe(
    "unused",
  );
});

test("offline, uninstrumented and unreported models stay in the catalogue as unknown", () => {
  const definitions = [
    { provider: "google", model: "voice", role: "Voz", sourceId: "server" },
  ];
  const offline = buildUsageCatalog(
    [source([{ ...snapshot(), requests: 2, reportedResponses: 2 }], false)],
    definitions,
  );
  expect(offline.every((entry) => entry.status === "unavailable")).toBe(true);
  expect(
    offline.every((entry) =>
      entry.measurements.every((measurement) => measurement.snapshot === null),
    ),
  ).toBe(true);
  const unreported = buildUsageCatalog(
    [source([{ ...snapshot(), requests: 1, unreportedResponses: 1 }])],
    [],
  );
  expect(unreported[0].status).toBe("unavailable");
});

test("same-model deployments retain separate budgets and queued work is active before first admission", () => {
  const first = { ...snapshot(), queued: 1 };
  const second = { ...snapshot(), id: "2", tokensPerMinute: 48_000 };
  const row = buildUsageCatalog(
    [source([first, second])],
    [
      {
        provider: "openai",
        model: "test",
        role: "Principal",
        sourceId: "server",
      },
    ],
  )[0];
  expect(row.status).toBe("active");
  expect(row.measurements).toHaveLength(2);
  expect(
    row.measurements.map(
      (measurement) => measurement.snapshot?.tokensPerMinute,
    ),
  ).toEqual([24_000, 48_000]);
});
