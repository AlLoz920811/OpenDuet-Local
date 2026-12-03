import { expect, test } from "bun:test";
import { modelUsageSnapshots } from "@openbot/shared/model-budget";
import { estimateCatalogCost } from "@openbot/shared/model-pricing";
import { buildUsageCatalog } from "@openbot/shared/model-usage-catalog";
import type { Database } from "../src/db/client";
import { openDuetModels } from "../src/openduet/model-selection";
import { gemini4Enabled, isVertexModel } from "../src/openduet/multiagent/contracts";
import { createMultiAgentRuntime } from "../src/openduet/multiagent/runtime";
import { createVertexModelCall } from "../src/openduet/multiagent/vertex-model";
import { createModelCall } from "../src/openduet/multiagent/models";

test("each active model starts idle and reuses the same counters after measured responses", async () => {
  const previousBase = process.env.OPENAI_BASE_URL;
  process.env.OPENAI_BASE_URL =
    "https://telemetry-startup.example.test/openai/v1";
  const before = new Set(modelUsageSnapshots().map((snapshot) => snapshot.id));
  let networkCalls = 0;
  const seenModels: string[] = [];
  try {
    const project = "telemetry-stack-fixture";
    const initialize = () => createMultiAgentRuntime({
      key: "synthetic-key", project, database: {} as Database, toolsFor: async () => [],
    });
    initialize();
    const vertex = createVertexModelCall(project, {
      getAccessToken: async () => "fixture",
      request: (async (url) => {
        networkCalls++;
        seenModels.push(String(url).split("/models/")[1].split(":")[0]);
        return Response.json({
          candidates: [{ finishReason: "STOP", content: { role: "model", parts: [{ text: "OK" }] } }],
          usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 20, totalTokenCount: 220 },
        });
      }) as typeof fetch,
    });
    const openai = createModelCall("synthetic-key", (async (_url, init) => {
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
    const expected = (gemini4Enabled
      ? ["gemini-4-argon", "gemini-4-carbon", "gemini-4-hydrogen", "gemini-4-neon"]
      : ["gemini-3.8-flash", "gemini-4-argon", openDuetModels.astra, openDuetModels.sol, "gpt-6-luna", "gpt-6.1-terra"]).sort();
    const priced = gemini4Enabled ? 1 : 5;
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
          provider: isVertexModel(model) ? "google" : "openai",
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
      partial: true,
      estimatedModels: priced,
    });
    for (const model of expected)
      await (isVertexModel(model) ? vertex : openai)(
        model,
        "low",
        { input: "Synthetic telemetry test" },
        new AbortController().signal,
      );
    expect(seenModels).toEqual(expected);
    expect(networkCalls).toBe(expected.length);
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
    expect(total.partial).toBe(true);
    expect(total.estimatedModels).toBe(priced);
    const openaiCost = openDuetModels.astra === "gpt-6.2-astra" ? 0.00333 : 0.00393;
    expect(total.totalUsd).toBeCloseTo(0.0012 + (gemini4Enabled ? 0 : openaiCost), 10);
    // Another runtime using the same endpoint must not reset or duplicate counters.
    initialize();
    expect(registered()).toHaveLength(expected.length);
    expect(registered().map((snapshot) => snapshot.actual)).toEqual(
      used.map((snapshot) => snapshot.actual),
    );
  } finally {
    if (previousBase === undefined) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = previousBase;
  }
});
