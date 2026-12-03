import { expect, test } from "bun:test";
import { EventType, type BaseEvent } from "@ag-ui/client";
import { ORCHESTRATOR_FAILURE_METADATA } from "@openbot/shared/pilot-execution";
import {
  BuiltInAgentWithSaneHistory,
  RunBuiltAgent,
} from "@openbot/toolkit/copilotkit/agents";
import { firstValueFrom, from, throwError, toArray } from "rxjs";
import { z } from "zod";
import type { PlanLanguageModel } from "../src/agents/plan-model";
import { stopAfterToolFailure } from "../src/agents/efficient-model";
import { outputLimitCause } from "../src/openduet/failure-summary";
import { replyToTurnFailure } from "../src/openduet/turn-failure-reply";

const turn = { threadId: "chat", runId: "request" };
const start = { type: EventType.RUN_STARTED, ...turn } as const;
const finish = { type: EventType.RUN_FINISHED, ...turn } as const;
const summary = (events: BaseEvent[]) =>
  events
    .filter((event) => event.type === EventType.TEXT_MESSAGE_CONTENT)
    .map((event) => event.delta)
    .at(-1);
const collect = (events: BaseEvent[]) =>
  firstValueFrom(replyToTurnFailure(from(events), turn).pipe(toArray()));
const toolStart = (toolCallId: string, toolCallName: string) =>
  ({ type: EventType.TOOL_CALL_START, toolCallId, toolCallName }) as const;
const toolResult = (toolCallId: string, content: string) =>
  ({
    type: EventType.TOOL_CALL_RESULT,
    toolCallId,
    messageId: "result-" + toolCallId,
    content,
  }) as const;

test("closes an SDK turn truncated after partial output without a second model call", async () => {
  let modelCalls = 0;
  const model: PlanLanguageModel = {
    specificationVersion: "v3",
    provider: "fixture",
    modelId: "fixture",
    supportedUrls: {},
    async doGenerate() {
      throw Error("unexpected request");
    },
    async doStream() {
      modelCalls++;
      type Result = Awaited<ReturnType<PlanLanguageModel["doStream"]>>;
      const stream: Result["stream"] = new ReadableStream({
        start(controller) {
          controller.enqueue({ type: "stream-start", warnings: [] });
          controller.enqueue({ type: "text-start", id: "partial" });
          controller.enqueue({
            type: "text-delta",
            id: "partial",
            delta: "Avance parcial",
          });
          controller.enqueue({ type: "text-end", id: "partial" });
          controller.enqueue({
            type: "finish",
            finishReason: { unified: "length", raw: "MAX_TOKENS" },
            usage: {
              inputTokens: {
                total: 4,
                noCache: 4,
                cacheRead: 0,
                cacheWrite: 0,
              },
              outputTokens: { total: 2, text: 2, reasoning: 0 },
            },
          });
          controller.close();
        },
      });
      return { stream };
    },
  };
  const inner = new BuiltInAgentWithSaneHistory(
    { model, prompt: "Fixture" },
    { observe: (events) => events },
  );
  const agent = new RunBuiltAgent(
    { agentId: "openduet", description: "Fixture" },
    inner,
    async () => inner,
    replyToTurnFailure,
  ).clone();
  const result = await firstValueFrom(
    agent
      .run({
        ...turn,
        messages: [{ id: "user1", role: "user", content: "Prueba aislada." }],
        tools: [],
        state: null,
        context: [],
        forwardedProps: {},
      })
      .pipe(toArray()),
  );
  expect(modelCalls).toBe(1);
  expect(
    result.some(
      (event) =>
        event.type === EventType.TEXT_MESSAGE_CONTENT &&
        event.delta === "Avance parcial",
    ),
  ).toBe(true);
  expect(summary(result)).toContain(outputLimitCause);
  expect(result.at(-1)).toMatchObject({
    type: EventType.RUN_FINISHED,
    metadata: { finishReason: "length", [ORCHESTRATOR_FAILURE_METADATA]: true },
  });
});

test("collects failures in the current parallel tool step and stops before another step", async () => {
  const result = await collect([
    start,
    toolStart("1", "write_report"),
    toolStart("2", "verify_report"),
    toolResult("1", "Error: permission denied, synthetic-secret"),
    toolResult("2", JSON.stringify({ ok: false, error: "request timed out" })),
    toolStart("3", "unexpected_call"),
    finish,
  ]);
  expect(
    result.filter((event) => event.type === EventType.TOOL_CALL_RESULT),
  ).toHaveLength(2);
  expect(
    result.filter((event) => event.type === EventType.TOOL_CALL_START),
  ).toHaveLength(2);
  expect(summary(result)).toContain("write_report");
  expect(summary(result)).toContain("verify_report");
  expect(summary(result)).toContain("tiempo de espera");
  expect(summary(result)).not.toContain("synthetic-secret");
});

test("a native tool exception closes the SDK turn before the model can dispatch another step", async () => {
  let modelCalls = 0;
  let toolCalls = 0;
  const model: PlanLanguageModel = {
    specificationVersion: "v3",
    provider: "fixture",
    modelId: "fixture",
    supportedUrls: {},
    async doGenerate() {
      throw Error("unexpected request");
    },
    async doStream() {
      modelCalls++;
      if (modelCalls > 1) throw Error("unexpected next model step");
      type Result = Awaited<ReturnType<PlanLanguageModel["doStream"]>>;
      const stream: Result["stream"] = new ReadableStream({
        start(controller) {
          controller.enqueue({ type: "stream-start", warnings: [] });
          controller.enqueue({
            type: "tool-call",
            toolCallId: "tool-synthetic",
            toolName: "verify_report",
            input: "{}",
          });
          controller.enqueue({
            type: "finish",
            finishReason: { unified: "tool-calls", raw: undefined },
            usage: {
              inputTokens: {
                total: 4,
                noCache: 4,
                cacheRead: 0,
                cacheWrite: 0,
              },
              outputTokens: { total: 2, text: 2, reasoning: 0 },
            },
          });
          controller.close();
        },
      });
      return { stream };
    },
  };
  const inner = new BuiltInAgentWithSaneHistory(
    {
      model: stopAfterToolFailure(model),
      prompt: "Fixture",
      maxSteps: 3,
      tools: [
        {
          name: "verify_report",
          description: "Fixture",
          parameters: z.object({}),
          execute: async () => {
            toolCalls++;
            throw Error("request timed out, synthetic-secret");
          },
        },
      ],
    },
    { observe: (events) => events },
  );
  const agent = new RunBuiltAgent(
    { agentId: "openduet", description: "Fixture" },
    inner,
    async () => inner,
    replyToTurnFailure,
  );
  const result = await firstValueFrom(
    agent
      .run({
        ...turn,
        messages: [{ id: "user1", role: "user", content: "Prueba aislada." }],
        tools: [],
        state: null,
        context: [],
        forwardedProps: {},
      })
      .pipe(toArray()),
  );
  expect(toolCalls).toBe(1);
  expect(modelCalls).toBe(1);
  expect(summary(result)).toContain("verify_report");
  expect(summary(result)).toContain("tiempo de espera");
  expect(summary(result)).not.toContain("synthetic-secret");
});

test("closes pending assistant text when the stream breaks", async () => {
  const result = await collect([
    start,
    {
      type: EventType.TEXT_MESSAGE_START,
      role: "assistant",
      messageId: "partial",
    },
    {
      type: EventType.TEXT_MESSAGE_CONTENT,
      messageId: "partial",
      delta: "Progreso",
    },
  ]);
  expect(result[3]).toMatchObject({
    type: EventType.TEXT_MESSAGE_END,
    messageId: "partial",
  });
  expect(summary(result)).toContain("se interrumpió");
  expect(result.at(-1)).toMatchObject(finish);
});

test("reports the step limit after executed tools and preserves a request for a client tool", async () => {
  const last = { ...finish, metadata: { finishReason: "tool-calls" } };
  const started = toolStart("1", "read_report");
  const completed = toolResult("1", JSON.stringify({ ok: true }));
  expect(summary(await collect([start, started, completed, last]))).toContain(
    "agotó sus pasos",
  );
  expect(await collect([start, started, last])).toEqual([start, started, last]);
});

test("a new question and an explicit tool denial can still reach the model", async () => {
  const reached = new Error("model received this step");
  const guarded = stopAfterToolFailure({
    specificationVersion: "v3",
    provider: "fixture",
    modelId: "fixture",
    supportedUrls: {},
    async doGenerate() {
      throw reached;
    },
    async doStream() {
      throw reached;
    },
  });
  const failure = {
    role: "tool" as const,
    content: [
      {
        type: "tool-result" as const,
        toolCallId: "old",
        toolName: "verify_report",
        output: {
          type: "error-text" as const,
          value: "The old attempt failed",
        },
      },
    ],
  };
  await expect(
    guarded.doGenerate({
      prompt: [
        failure,
        {
          role: "user",
          content: [{ type: "text", text: "Una pregunta nueva." }],
        },
      ],
    }),
  ).rejects.toBe(reached);
  await expect(
    guarded.doGenerate({
      prompt: [
        {
          role: "tool",
          content: [
            {
              ...failure.content[0]!,
              output: { type: "execution-denied" },
            },
          ],
        },
      ],
    }),
  ).rejects.toBe(reached);
});

test("surfaces failures before the orchestrator constructs its agent", async () => {
  const unused = new BuiltInAgentWithSaneHistory(
    { type: "custom", factory: async function* () {} },
    { observe: (events) => events },
  );
  const agent = new RunBuiltAgent(
    { agentId: "openduet", description: "Fixture" },
    unused,
    async () => {
      throw Error("fetch failed");
    },
    replyToTurnFailure,
  );
  const result = await firstValueFrom(
    agent
      .run({
        ...turn,
        messages: [],
        tools: [],
        state: null,
        context: [],
        forwardedProps: {},
      })
      .pipe(toArray()),
  );
  expect(result[0]).toEqual(start);
  expect(summary(result)).toContain("Se interrumpió la conexión");
});

test("passes approvals, deliberate stops and successful reads of past failures through", async () => {
  const approval: BaseEvent[] = [
    start,
    toolStart("1", "write_report"),
    {
      type: EventType.CUSTOM,
      name: "openbot.headless.waiting",
      value: { kind: "approval" },
    },
    {
      ...finish,
      outcome: {
        type: "interrupt",
        interrupts: [{ id: "1", reason: "human_input" }],
      },
    },
  ];
  const read = [
    start,
    toolStart("1", "get_multi_agent_workflow"),
    toolResult(
      "1",
      JSON.stringify({ id: crypto.randomUUID(), status: "failed", tasks: [] }),
    ),
    finish,
  ];
  const cancelled = new DOMException("cancelled by the person", "AbortError");
  expect(await collect(approval)).toEqual(approval);
  expect(await collect(read)).toEqual(read);
  await expect(
    firstValueFrom(
      replyToTurnFailure(
        throwError(() => cancelled),
        turn,
      ).pipe(toArray()),
    ),
  ).rejects.toBe(cancelled);
});
