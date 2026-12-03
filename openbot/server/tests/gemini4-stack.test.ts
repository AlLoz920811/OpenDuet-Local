import { expect, test } from "bun:test";
import { openDuetModelsFor } from "../src/openduet/model-selection";
import type { PlanLanguageModel } from "../src/agents/plan-model";
import { recoverEmptyVertexTurn, withHistoricalReceipts } from "../src/agents/vertex-chat-model";
import {
  agentModels,
  evaluationModel,
  gemini4AgentModels,
  gemini4Enabled,
  legacyAgentModels,
  specialistModel,
  type TaskState,
} from "../src/openduet/multiagent/contracts";

const task = (role: TaskState["role"]): TaskState => ({
  id: "fixture",
  role,
  objective: "Prepare a local fixture",
  acceptance: ["Return the fixture"],
  dependsOn: [],
  status: "pending",
  attempt: 0,
});

test("historical Foundry deployment IDs remain distinct from version 6.2", () => {
  expect(openDuetModelsFor({ OPENDUET_MODEL_GENERATION: "previous" })).toEqual({
    sol: "gpt-6.1-sol", astra: "gpt-6-astra",
  });
  expect(openDuetModelsFor({ OPENDUET_MODEL_GENERATION: "6.2" })).toEqual({
    sol: "gpt-6.2-sol", astra: "gpt-6.2-astra",
  });
});

test("Gemini 4 covers every role and keeps prior workflows on their native model", () => {
  expect(Object.keys(gemini4AgentModels).sort()).toEqual(
    Object.keys(legacyAgentModels).sort(),
  );
  expect(
    new Set(Object.values(gemini4AgentModels).map(({ model }) => model)).size,
  ).toBe(4);
  expect(agentModels.orchestrator).toEqual(
    gemini4Enabled
      ? gemini4AgentModels.orchestrator
      : legacyAgentModels.orchestrator,
  );
  const artist = task("artista");
  expect(specialistModel(artist)).toEqual(gemini4AgentModels.artista);
  const developer = task("developer");
  expect(specialistModel(developer)).toEqual(agentModels.developer);
  developer.checkpoint = { steps: 1, input: [], calls: [] };
  expect(specialistModel(developer)).toEqual(legacyAgentModels.developer);
  developer.checkpoint.model = gemini4AgentModels.developer;
  expect(specialistModel(developer)).toEqual(gemini4AgentModels.developer);
});

test("Gemini evaluation changes model when the author uses Argon or when a difficult review warrants it", () => {
  if (!gemini4Enabled) {
    expect(evaluationModel(task("researcher"))).toEqual(
      legacyAgentModels.evaluator,
    );
    return;
  }
  expect(evaluationModel(task("developer")).model).toBe("gemini-4-argon");
  expect(evaluationModel(task("researcher")).model).toBe("gemini-4-carbon");
  const architect = task("architect");
  expect(evaluationModel(architect).model).toBe("gemini-4-neon");
  const programmer = task("programador");
  expect(specialistModel(programmer).effort).toBe("high");
  programmer.dependsOn = ["design", "assets"];
  expect(specialistModel(programmer).effort).toBe("xhigh");
});

test("a detached approval receipt with an empty name is presented as saved data", () => {
  const prompt = withHistoricalReceipts([{role:"tool",content:[{type:"tool-result",toolCallId:"saved",toolName:"",output:{type:"text",value:"scene created"}}]}]);
  expect(prompt[0]?.role).toBe("user");
  expect(JSON.stringify(prompt)).toContain("scene created");
  expect(JSON.stringify(prompt)).not.toContain('"toolName":""');
});

test("AG-UI history keeps tool receipts and the active Gemini function exchange intact", () => {
  const call = {
    type: "tool-call" as const,
    toolCallId: "call",
    toolName: "read_fixture",
    input: {},
  };
  const message = { role: "assistant" as const, content: [call] };
  const result = {
    role: "tool" as const,
    content: [
      {
        type: "tool-result" as const,
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        output: { type: "text" as const, value: "synthetic fixture" },
      },
    ],
  };
  const history = withHistoricalReceipts([message, result]);
  expect(history).toHaveLength(1);
  expect(history[0].role).toBe("user");
  expect(JSON.stringify(history)).toContain("synthetic fixture");
  const signed = {
    ...message,
    content: [
      {
        ...call,
        providerOptions: { google: { thoughtSignature: "native-signature" } },
      },
    ],
  };
  expect(withHistoricalReceipts([signed, result])).toEqual([signed, result]);
});

test("empty reasoning is retried once before output and native tool inputs are never replayed", async () => {
  type Part = Awaited<ReturnType<PlanLanguageModel["doStream"]>>["stream"] extends ReadableStream<infer T> ? T : never;
  const usage = { inputTokens: { total: 5 }, outputTokens: { total: 5 } };
  for (const started of [true, false]) {
    let calls = 0;
    const transport: PlanLanguageModel = {
      specificationVersion: "v3", provider: "fixture", modelId: "fixture", supportedUrls: {},
      async doGenerate() { throw new Error("unexpected generation"); },
      async doStream(options) {
        calls++;
        const parts: Part[] = [];
        if (started) parts.push({ type: "tool-input-start", id: "only", toolName: "delegar" });
        if (calls === 2) {
          expect(options.prompt[0].role).toBe("system");
          expect(options.maxOutputTokens).toBeGreaterThan(100);
          parts.push({ type: "text-delta", id: "final", delta: "Listo" });
        }
        parts.push({ type: "finish", usage: { ...usage,
          inputTokens: { total: 5, noCache: 5, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 5, text: 1, reasoning: 4 } }, finishReason: { unified: "length", raw: "MAX_TOKENS" } });
        return { stream: new ReadableStream({ start(controller) {
          for (const part of parts) controller.enqueue(part);
          controller.close();
        } }) };
      },
    };
    const { stream } = await recoverEmptyVertexTurn(transport).doStream({ prompt: [], maxOutputTokens: 100 });
    const result: Part[] = [];
    for await (const part of stream) result.push(part);
    expect(calls).toBe(started ? 1 : 2);
    expect(result.filter(part => part.type === "finish")).toHaveLength(1);
    expect(result.some(part => part.type === "text-delta")).toBe(!started);
  }
});
