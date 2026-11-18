import { expect, spyOn, test } from "bun:test";
import { AsyncResource } from "node:async_hooks";
import { type BaseEvent, EventType, type RunAgentInput } from "@ag-ui/client";
import type { BuiltInAgentClassicConfig } from "@copilotkit/runtime/v2";
import { BuiltInAgentWithSaneHistory } from "@openbot/toolkit/copilotkit/agents";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import {
  executeNativeApprovalTool,
  nativeApprovalRun,
} from "@openbot/toolkit/native-approval";
import { ReplaySubject } from "rxjs";
import { z } from "zod";
import { currentApprovalContext } from "../src/approvals/types";
import { buildAgents, builtInAgentConfiguration } from "../src/copilot";

test("detached native calls reject ambiguous active identities and discard finished runs", async () => {
  const sources = [
    new ReplaySubject<BaseEvent>(),
    new ReplaySubject<BaseEvent>(),
  ];
  let starts = 0;
  let ready!: () => void;
  const registered = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const subscriptions = sources.map((source, index) => {
    const input: RunAgentInput = {
      threadId: `isolated-${index}`,
      runId: `run-${index}`,
      messages: [],
      state: {},
      context: [],
      tools: [],
      forwardedProps: {},
    };
    return nativeApprovalRun(input, () => source).subscribe((event) => {
      if (event.type === EventType.TOOL_CALL_START && ++starts === 2) ready();
    });
  });
  let effects = 0;
  try {
    for (const source of sources)
      source.next({
        type: EventType.TOOL_CALL_START,
        toolCallId: "collision-fixture",
        toolCallName: "write",
        parentMessageId: "message",
      });
    await registered;
    await expect(
      executeNativeApprovalTool(
        "write",
        {},
        "collision-fixture",
        undefined,
        async () => {
          effects++;
        },
      ),
    ).rejects.toThrow("ambiguous");
  } finally {
    for (const subscription of subscriptions) subscription.unsubscribe();
  }
  await expect(
    executeNativeApprovalTool(
      "write",
      {},
      "collision-fixture",
      undefined,
      async () => {
        effects++;
      },
    ),
  ).rejects.toThrow("not emitted");
  expect(effects).toBe(0);
});

test("native API tools retain approval context through asynchronous delegated execution", async () => {
  type Model = Extract<
    BuiltInAgentClassicConfig["model"],
    { specificationVersion: "v3" }
  >;
  const captured: unknown[] = [];
  const events: unknown[] = [];
  const model: Model = {
    specificationVersion: "v3",
    provider: "offline",
    modelId: "offline",
    supportedUrls: {},
    doGenerate: async () => {
      throw new Error("Streaming only");
    },
    doStream: async () => ({
      stream: new ReadableStream({
        start(controller) {
          controller.enqueue({ type: "stream-start", warnings: [] });
          controller.enqueue({
            type: "tool-call",
            toolCallId: "native-delegated-call",
            toolName: "perform_workflow_action",
            input: '{"workflowId":"fixture"}',
          });
          controller.enqueue({
            type: "finish",
            finishReason: { unified: "tool-calls", raw: "tool_calls" },
            usage: {
              inputTokens: {
                total: 0,
                noCache: 0,
                cacheRead: 0,
                cacheWrite: 0,
              },
              outputTokens: { total: 0, text: 0, reasoning: 0 },
            },
          });
          controller.close();
        },
      }),
    }),
  };
  const config = builtInAgentConfiguration(
    {
      id: "bot",
      name: "Bot",
      type: "built_in",
      systemPrompt: "Execute the pending action.",
    },
    { provider: "openai", defaultModel: "offline" },
    "unused",
    [
      {
        name: "perform_workflow_action",
        ref: "bot/perform_workflow_action",
        description: "Perform pending action",
        parameters: z.object({ workflowId: z.string() }),
        execute: async () => {
          await new Promise((resolve) => setTimeout(resolve, 0));
          const continuation = currentApprovalContext();
          captured.push(continuation);
          throw new HeadlessToolSuspension("Waiting", {
            kind: "approval",
            approvalId: "fixture",
            requestId: "fixture",
            continuation,
          });
        },
      },
    ],
  );
  if (!("model" in config)) throw new Error("Expected classic config");
  // Network stream callbacks can arrive in a resource created outside the run's ALS scope.
  const detached = new AsyncResource("provider-stream-fixture");
  const agent = new BuiltInAgentWithSaneHistory(
    {
      ...config,
      model,
      tools: config.tools?.map((tool) => ({
        ...tool,
        execute: tool.execute
          ? (...args: Parameters<NonNullable<typeof tool.execute>>) =>
              detached.runInAsyncScope(tool.execute!, undefined, ...args)
          : undefined,
      })),
    },
    { observe: (stream) => stream },
  ).clone();
  agent.threadId = "native-thread";
  agent.setMessages([
    { id: "user", role: "user", content: "Rename the synthetic copy." },
  ]);
  await agent.runAgent(
    { runId: "native-run" },
    {
      onEvent: ({ event }) => {
        events.push(event);
      },
    },
  );
  expect(captured).toEqual([
    expect.objectContaining({
      runId: "native-run",
      threadId: "native-thread",
      toolCallId: "native-delegated-call",
      toolName: "perform_workflow_action",
    }),
  ]);
  expect(events).toContainEqual(
    expect.objectContaining({
      type: "RUN_FINISHED",
      outcome: expect.objectContaining({ type: "interrupt" }),
    }),
  );
});

test("a real built-in native tool carries provider call identity and suspends AG-UI without a fake tool result", async () => {
  const transport = spyOn(globalThis, "fetch").mockImplementation(
    async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      return new Response(
        [
          { type: "RUN_STARTED", threadId: body.threadId, runId: body.runId },
          {
            type: "TOOL_CALL_START",
            toolCallId: "provider-write-call",
            toolCallName: "mcp__files__save",
            parentMessageId: "provider-message",
          },
          {
            type: "TOOL_CALL_ARGS",
            toolCallId: "provider-write-call",
            delta: '{"path":"report.txt"}',
          },
          { type: "TOOL_CALL_END", toolCallId: "provider-write-call" },
          { type: "RUN_FINISHED", threadId: body.threadId, runId: body.runId },
        ]
          .map((event) => `data: ${JSON.stringify(event)}\n\n`)
          .join(""),
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  );
  const captured: unknown[] = [],
    events: unknown[] = [];
  try {
    const agents = await buildAgents(
      [
        {
          id: "bot",
          name: "Bot",
          type: "built_in",
          systemPrompt: "Save the requested report.",
        },
      ],
      {
        provider: "openai",
        defaultModel: "unused",
        plan: {
          provider: "chatgpt",
          endpoint: new URL("https://owned.example/ag-ui"),
          token: "test-owned",
        },
      },
      null,
      undefined,
      async () => [
        {
          name: "mcp__files__save",
          ref: "files/save",
          description: "Save file",
          parameters: z.object({ path: z.string() }),
          initiator: { kind: "routine", id: "routine" },
          execute: async () => {
            const context = currentApprovalContext();
            captured.push(context);
            throw new HeadlessToolSuspension("Waiting for approval", {
              kind: "approval",
              approvalId: "approval",
              requestId: "approval",
              continuation: context,
            });
          },
        },
      ],
    );
    const agent = agents.bot;
    if (!agent) throw new Error("missing agent");
    agent.threadId = "canonical-thread";
    agent.setMessages([
      { id: "request", role: "user", content: "Save report" },
    ]);
    await agent.runAgent(
      {
        runId: "canonical-run",
        context: [{ description: "Project", value: "42" }],
      },
      {
        onEvent: ({ event }) => {
          events.push(event);
        },
      },
    );
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({
      runId: "canonical-run",
      threadId: "canonical-thread",
      toolCallId: "provider-write-call",
      toolName: "mcp__files__save",
      args: { path: "report.txt" },
      initiator: { kind: "routine", id: "routine" },
      context: [{ description: "Project", value: "42" }],
    });
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "CUSTOM",
        name: "openbot.headless.waiting",
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "RUN_FINISHED",
        outcome: expect.objectContaining({ type: "interrupt" }),
      }),
    );
    expect(events).not.toContainEqual(
      expect.objectContaining({ type: "TOOL_CALL_RESULT" }),
    );
    expect(events).not.toContainEqual(
      expect.objectContaining({ type: "RUN_ERROR" }),
    );
  } finally {
    transport.mockRestore();
  }
});
