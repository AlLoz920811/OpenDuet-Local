import { expect, test } from "bun:test";
import { modelUsageSnapshots } from "@openbot/shared/model-budget";
import { estimateCatalogCost } from "@openbot/shared/model-pricing";
import { buildUsageCatalog } from "@openbot/shared/model-usage-catalog";
import { createModelCall } from "../src/openduet/multiagent/models";

test("all four OpenAI models have idle telemetry before first use and reuse those counters for responses", async () => {
  const previousBase = process.env.OPENAI_BASE_URL;
  process.env.OPENAI_BASE_URL =
    "https://telemetry-startup.example.test/openai/v1";
  const before = new Set(modelUsageSnapshots().map((snapshot) => snapshot.id));
  let networkCalls = 0;
  const seenModels: string[] = [];
  try {
    const call = createModelCall("synthetic-key", (async (_url, init) => {
      networkCalls++;
      seenModels.push(JSON.parse(String(init?.body)).model);
      return Response.json({
        status: "completed",
        output: [],
        usage: { input_tokens: 200, output_tokens: 20, total_tokens: 220 },
      });
    }) as typeof fetch);
    const registered = () =>
      modelUsageSnapshots().filter((snapshot) => !before.has(snapshot.id));
    const idle = registered();
    const expected = [
      "gpt-6-astra",
      "gpt-6-luna",
      "gpt-6.1-sol",
      "gpt-6.1-terra",
    ];
    expect(idle.map((snapshot) => snapshot.model).sort()).toEqual(expected);
    expect(networkCalls).toBe(0);
    for (const snapshot of idle) {
      expect(snapshot.actual).toEqual({ input: 0, output: 0, total: 0 });
      expect(snapshot.requests).toBe(0);
      expect(snapshot.reservedTokens).toBe(0);
      expect(snapshot.reportedResponses).toBe(0);
    }
    const catalog = () =>
      buildUsageCatalog(
        [
          {
            id: "server",
            label: "Servidor",
            available: true,
            models: registered(),
          },
        ],
        expected.map((model) => ({
          provider: "openai",
          model,
          role: "Multiagente: test",
          sourceId: "server",
        })),
      );
    expect(
      catalog().every(
        (entry) =>
          entry.status === "unused" && entry.measurements[0]?.snapshot !== null,
      ),
    ).toBe(true);
    expect(estimateCatalogCost(catalog())).toMatchObject({
      totalUsd: 0,
      partial: false,
      estimatedModels: 4,
    });
    for (const model of expected)
      await call(
        model,
        "low",
        { input: "Synthetic telemetry test" },
        new AbortController().signal,
      );
    expect(seenModels).toEqual(expected);
    expect(networkCalls).toBe(4);
    const used = registered();
    expect(used.map((snapshot) => snapshot.id)).toEqual(
      idle.map((snapshot) => snapshot.id),
    );
    for (const snapshot of used) {
      expect(snapshot.requests).toBe(1);
      expect(snapshot.reportedResponses).toBe(1);
      expect(snapshot.unreportedResponses).toBe(0);
      expect(snapshot.actual).toEqual({ input: 200, output: 20, total: 220 });
    }
    expect(catalog().every((entry) => entry.status === "active")).toBe(true);
    const total = estimateCatalogCost(catalog());
    expect(total.partial).toBe(false);
    expect(total.estimatedModels).toBe(4);
    expect(total.totalUsd).toBeCloseTo(0.00393, 10);
    // Another runtime using the same endpoint must not reset or duplicate counters.
    createModelCall("synthetic-key", (async () => {
      throw new Error("Must not call network during initialization");
    }) as typeof fetch);
    expect(registered()).toHaveLength(4);
    expect(registered().map((snapshot) => snapshot.actual)).toEqual(
      used.map((snapshot) => snapshot.actual),
    );
  } finally {
    if (previousBase === undefined) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = previousBase;
  }
});
