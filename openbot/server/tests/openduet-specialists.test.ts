import { expect, spyOn, test } from "bun:test";
import { BuiltInAgent } from "@copilotkit/runtime/v2";
import { ModelBudget, modelBudgetPolicy } from "../../shared/model-budget";
import type { AuditEventInput } from "../src/audit";
import {
  createResearcher,
  createSpecialistTool,
  runProgramming,
} from "../src/openduet/specialists";

test("the original turn gets both results, with duplicate calls sharing one batch", async () => {
  const audit: AuditEventInput[] = [];
  let started: () => void = () => {};
  const programmingStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  let finish: () => void = () => {};
  const researchStarted = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const tool = createSpecialistTool({
    actorId: "owner",
    input: { runId: "run", threadId: "original-chat" },
    maxAssignments: 2,
    auditStore: {
      insert: async (event) => {
        audit.push(event);
      },
    },
    programming: async (task) => {
      expect(task).toBe("Test the code");
      started();
      await researchStarted;
      return { text: "Tests passed" };
    },
    research: async (task) => {
      await programmingStarted;
      expect(task).toBe("Find public docs");
      finish();
      return {
        text: "Found docs",
        sources: [{ title: "Docs", url: "https://example.org/docs" }],
      };
    },
  });
  const args = { programming: "Test the code", research: "Find public docs" };
  const [result, duplicate] = await Promise.all([
    tool.execute(args),
    tool.execute(args),
  ]);
  expect(duplicate).toBe(result);
  expect(JSON.parse(result).results).toEqual([
    {
      role: "programming",
      model: "openai/gpt-6.1-sol",
      status: "completed",
      answer: { text: "Tests passed" },
    },
    {
      role: "research",
      model: "vertex/gemini-4-argon",
      status: "completed",
      answer: {
        text: "Found docs",
        sources: [{ title: "Docs", url: "https://example.org/docs" }],
      },
    },
  ]);
  expect(audit).toHaveLength(2);
  expect(audit.every((event) => event.payload.thread === "original-chat")).toBe(
    true,
  );
  expect(await tool.execute({ programming: "A second batch" })).toContain(
    "already delegated",
  );
});

test("a specialist failure preserves the other result and hides provider details", async () => {
  const tool = createSpecialistTool({
    actorId: "owner",
    input: { runId: "run", threadId: "original-chat" },
    maxAssignments: 2,
    auditStore: { insert: async () => {} },
    programming: async () => ({ text: "Verified" }),
    research: async () => {
      throw new Error("provider details");
    },
  });
  const result = await tool.execute({
    programming: "Test",
    research: "Find a source",
  });
  expect(
    JSON.parse(result).results.map((item: { status: string }) => item.status),
  ).toEqual(["completed", "failed"]);
  expect(result).not.toContain("provider details");
});

test("a null assignment leaves that specialist idle", async () => {
  let programmingCalls = 0;
  const tool = createSpecialistTool({
    actorId: "owner",
    input: { runId: "run", threadId: "original-chat" },
    maxAssignments: 1,
    auditStore: { insert: async () => {} },
    programming: async () => {
      programmingCalls++;
      return { text: "Unused" };
    },
    research: async () => ({ text: "Found docs" }),
  });
  const result = await tool.execute({
    programming: null,
    research: "Find docs",
  });
  expect(
    JSON.parse(result).results.map((item: { role: string }) => item.role),
  ).toEqual(["research"]);
  expect(programmingCalls).toBe(0);
});

function grounded(
  finishReason = "STOP",
  sources = true,
  text = "Verified answer",
) {
  return Response.json({
    candidates: [
      {
        finishReason,
        content: {
          parts: [{ thought: true, text: "private thinking" }, { text }],
        },
        groundingMetadata: {
          groundingChunks: sources
            ? [
                { web: { title: "Docs", uri: "https://docs.python.org/3/" } },
                {
                  web: {
                    title: "Duplicate",
                    uri: "https://docs.python.org/3/",
                  },
                },
                { web: { uri: "https://user:password@example.org/private" } },
                { web: { uri: "http://example.org/insecure" } },
              ]
            : [],
        },
      },
    ],
  });
}

function researcher(
  responses: (Response | Error)[],
  now?: () => number,
  environment: Record<string, string | undefined> = {},
) {
  const calls: RequestInit[] = [];
  const waits: number[] = [];
  let budgetTime = 0;
  return {
    calls,
    waits,
    run: createResearcher("test-project", {
      environment,
      budget: new ModelBudget(modelBudgetPolicy("google", environment), {
        now: () => budgetTime,
        wait: async (ms) => {
          budgetTime += ms;
        },
      }),
      getAccessToken: async () => "test-credential",
      fetch: (async (_url: string | URL | Request, init?: RequestInit) => {
        calls.push(init ?? {});
        const response = responses.shift();
        if (response instanceof Error) throw response;
        if (!response) throw new Error("Unexpected extra request");
        return response;
      }) as typeof fetch,
      wait: async (ms) => {
        waits.push(ms);
      },
      now,
    }),
  };
}

test("research returns only grounded public sources and omits thinking", async () => {
  const probe = researcher([grounded()]);
  expect(
    await probe.run("Find docs", new AbortController().signal),
  ).toMatchObject({
    text: "Verified answer",
    sources: [{ title: "Docs", url: "https://docs.python.org/3/" }],
  });
  expect(probe.calls).toHaveLength(1);
});

test("research revises from saved grounding without requiring another search and passes evaluation context", async () => {
  const probe = researcher([
    grounded("STOP", false, "Corrected using saved documentation."),
  ]);
  const sources = [{ title: "Docs", url: "https://docs.python.org/3/" }];
  const answer = await probe.run("Find docs", new AbortController().signal, {
    workflowId: "workflow",
    taskId: "research",
    acceptance: ["Explain rounding"],
    revision: {
      previous: { text: "Original", sources },
      feedback: "Clarify rounding",
    },
  });
  expect(answer.sources).toEqual(sources);
  const body = JSON.parse(String(probe.calls[0]!.body));
  expect(body.systemInstruction.parts[0].text).toContain(
    "automatically evaluates",
  );
  expect(body.systemInstruction.parts[0].text).toContain("Search only when");
  expect(JSON.parse(body.contents[0].parts[0].text).revision.feedback).toBe(
    "Clarify rounding",
  );
  expect(probe.calls).toHaveLength(1);
});

test("research revisions keep prior and new grounding but never promote prose links to sources", async () => {
  const probe = researcher([
    grounded("STOP", true, "See https://invented.example.test/"),
  ]);
  const previous = {
    text: "Original",
    sources: [
      { title: "Saved", url: "https://docs.python.org/3/library/decimal.html" },
    ],
  };
  const answer = await probe.run("Find docs", new AbortController().signal, {
    revision: { previous, feedback: "Add evidence" },
  });
  expect(answer.sources?.map((source) => source.url)).toEqual([
    "https://docs.python.org/3/library/decimal.html",
    "https://docs.python.org/3/",
  ]);
  expect(
    answer.sources?.some((source) => source.url.includes("invented")),
  ).toBe(false);
});

test("research cannot use a revision with no valid saved grounding", async () => {
  const probe = researcher([]);
  await expect(
    probe.run("Find docs", new AbortController().signal, {
      revision: {
        previous: { text: "See https://docs.python.org/3/", sources: [] },
        feedback: "Clarify",
      },
    }),
  ).rejects.toMatchObject({ code: "ungrounded" });
  expect(probe.calls).toHaveLength(0);
});

test("research retries rate limits with Retry-After and transient server errors", async () => {
  const probe = researcher([
    new Response("private provider error", {
      status: 429,
      headers: { "retry-after": "2" },
    }),
    new Response(null, { status: 503 }),
    grounded(),
  ]);
  const answer = await probe.run("Find docs", new AbortController().signal);
  expect(answer.text).toBe("Verified answer");
  expect(probe.calls).toHaveLength(3);
  expect(probe.waits[0]).toBe(2000);
  expect(probe.waits[1]).toBeGreaterThanOrEqual(1000);
});

test("research caps retries and does not expose provider bodies", async () => {
  const probe = researcher(
    [503, 503, 503].map((status) => new Response("secret", { status })),
  );
  await expect(
    probe.run("Find docs", new AbortController().signal),
  ).rejects.toMatchObject({
    code: "http",
    details: { httpStatus: 503, attempt: 3 },
  });
  expect(probe.calls).toHaveLength(3);
});

test("research retries a dropped connection", async () => {
  const probe = researcher([
    new TypeError("network error with credential"),
    grounded(),
  ]);
  expect(
    (await probe.run("Find docs", new AbortController().signal)).text,
  ).toBe("Verified answer");
  expect(probe.calls).toHaveLength(2);
});

test.each([400, 401, 403, 404])(
  "research does not retry HTTP %s",
  async (status) => {
    const probe = researcher([new Response("secret", { status })]);
    await expect(
      probe.run("Find docs", new AbortController().signal),
    ).rejects.toMatchObject({
      code: "http",
      details: { httpStatus: status, attempt: 1 },
    });
    expect(probe.calls).toHaveLength(1);
    expect(probe.waits).toHaveLength(0);
  },
);

test("research recovers once from truncation with a bounded larger output budget", async () => {
  const probe = researcher([grounded("MAX_TOKENS"), grounded()]);
  await probe.run("Find docs", new AbortController().signal);
  expect(
    probe.calls.map(
      (call) => JSON.parse(String(call.body)).generationConfig.maxOutputTokens,
    ),
  ).toEqual([1536, 4096]);
});

test("research never reports ungrounded or repeatedly truncated output as complete", async () => {
  for (const [finish, sources, code] of [
    ["STOP", false, "ungrounded"],
    ["MAX_TOKENS", true, "incomplete"],
  ] as const) {
    const probe = researcher([
      grounded(finish, sources),
      grounded(finish, sources),
    ]);
    await expect(
      probe.run("Find docs", new AbortController().signal),
    ).rejects.toMatchObject({ code, details: { attempt: 2 } });
    expect(probe.calls).toHaveLength(2);
  }
});

test("research recovers an empty answer but does not retry a safety refusal", async () => {
  const empty = researcher([grounded("STOP", true, ""), grounded()]);
  expect(
    (await empty.run("Find docs", new AbortController().signal)).text,
  ).toBe("Verified answer");
  const blocked = researcher([grounded("SAFETY")]);
  await expect(
    blocked.run("Find docs", new AbortController().signal),
  ).rejects.toMatchObject({
    code: "incomplete",
    details: { finishReason: "SAFETY" },
  });
  expect(blocked.calls).toHaveLength(1);
});

test("research classifies malformed responses without logging raw data", async () => {
  for (const response of [
    new Response("not json"),
    Response.json(null),
    Response.json({ candidates: "secret" }),
  ]) {
    const probe = researcher([response]);
    await expect(
      probe.run("Find docs", new AbortController().signal),
    ).rejects.toMatchObject({ code: "invalid_response" });
    expect(probe.calls).toHaveLength(1);
  }
});

test("research respects a Retry-After that exceeds its remaining deadline", async () => {
  const probe = researcher([
    new Response(null, { status: 429, headers: { "retry-after": "120" } }),
  ]);
  await expect(
    probe.run("Find docs", new AbortController().signal),
  ).rejects.toMatchObject({ code: "http" });
  expect(probe.calls).toHaveLength(1);
  expect(probe.waits).toHaveLength(0);
});

test("unlimited research waits for provider cooldown and then returns grounded results", async () => {
  const probe = researcher(
    [
      new Response(null, { status: 429, headers: { "retry-after": "120" } }),
      grounded(),
    ],
    undefined,
    { OPENDUET_AGENT_TIMEOUT_MS: "0", OPENDUET_MODEL_MAX_WAIT_MS: "0" },
  );
  expect(
    (await probe.run("Find docs", new AbortController().signal)).text,
  ).toBe("Verified answer");
  expect(probe.calls).toHaveLength(2);
  expect(probe.waits).toEqual([120000]);
});

test("research does not start another request when its time budget is exhausted", async () => {
  let time = 0;
  const probe = researcher([new Response(null, { status: 503 })], () =>
    time++ === 0 ? 0 : 105000,
  );
  await expect(
    probe.run("Find docs", new AbortController().signal),
  ).rejects.toMatchObject({ code: "http" });
  expect(probe.calls).toHaveLength(1);
});

test("cancellation stops waiting even when credentials ignore the signal", async () => {
  const controller = new AbortController();
  const run = createResearcher("test-project", {
    getAccessToken: () => new Promise(() => {}),
  });
  const pending = run("Find docs", controller.signal);
  controller.abort(new DOMException("Cancelled", "AbortError"));
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
});

test("a cancelled specialist cannot hang its batch or overwrite the completed result", async () => {
  const controller = new AbortController();
  const audit: AuditEventInput[] = [];
  let researchStarted: () => void = () => {};
  const started = new Promise<void>((resolve) => {
    researchStarted = resolve;
  });
  const tool = createSpecialistTool({
    actorId: "owner",
    input: { runId: "cancelled-run", threadId: "original-chat" },
    maxAssignments: 2,
    auditStore: {
      insert: async (event) => {
        audit.push(event);
      },
    },
    signal: controller.signal,
    programming: async () => ({ text: "Code result" }),
    research: async () => {
      researchStarted();
      return new Promise(() => {});
    },
  });
  const pending = tool.execute({ programming: "Test", research: "Find docs" });
  await started;
  // Let the completed programming result reach the audit store before stopping research.
  await new Promise((resolve) => setTimeout(resolve, 0));
  controller.abort();
  const results = JSON.parse(await pending).results;
  expect(results.map((result: { status: string }) => result.status)).toEqual([
    "completed",
    "failed",
  ]);
  expect(results[1].failure.code).toBe("cancelled");
  expect(audit).toHaveLength(2);
});

test("the programmer does not accept a partial answer followed by a stream error", async () => {
  const run = spyOn(BuiltInAgent.prototype, "runAgent").mockImplementation(
    async (_parameters, subscriber) => {
      await subscriber?.onRunErrorEvent?.({
        event: { type: "RUN_ERROR", message: "private provider error" },
      } as never);
      return {
        result: undefined,
        newMessages: [
          { id: "partial", role: "assistant", content: "Partial answer" },
        ],
      };
    },
  );
  try {
    await expect(
      runProgramming({
        key: "test",
        task: "Test",
        tools: [],
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "provider_error" });
    expect(run).toHaveBeenCalledTimes(1);
  } finally {
    run.mockRestore();
  }
});

test.each(["length", "tool-calls"])(
  "the programmer rejects unfinished generation (%s) without replaying tools",
  async (finishReason) => {
    const run = spyOn(BuiltInAgent.prototype, "runAgent").mockImplementation(
      async (_parameters, subscriber) => {
        await subscriber?.onRunFinishedEvent?.({
          outcome: "success",
          pendingToolCallIds: [],
          event: { metadata: { finishReason } },
        } as never);
        return {
          result: undefined,
          newMessages: [
            { id: "partial", role: "assistant", content: "Partial code" },
          ],
        };
      },
    );
    try {
      await expect(
        runProgramming({
          key: "test",
          task: "Test",
          tools: [],
          signal: new AbortController().signal,
        }),
      ).rejects.toMatchObject({ code: "incomplete" });
      expect(run).toHaveBeenCalledTimes(1);
    } finally {
      run.mockRestore();
    }
  },
);

test("the programmer preserves a complete answer instead of silently cutting code", async () => {
  const code = "x".repeat(6500);
  const run = spyOn(BuiltInAgent.prototype, "runAgent").mockImplementation(
    async (_parameters, subscriber) => {
      await subscriber?.onRunFinishedEvent?.({
        outcome: "success",
        pendingToolCallIds: [],
        event: { metadata: { finishReason: "stop" } },
      } as never);
      return {
        result: undefined,
        newMessages: [{ id: "complete", role: "assistant", content: code }],
      };
    },
  );
  try {
    const answer = await runProgramming({
      key: "test",
      task: "Test",
      tools: [],
      signal: new AbortController().signal,
    });
    expect(answer.text).toBe(code);
  } finally {
    run.mockRestore();
  }
});

test("research cancellation during backoff prevents another provider call", async () => {
  const controller = new AbortController();
  let calls = 0;
  const run = createResearcher("test-project", {
    getAccessToken: async () => "test",
    fetch: (async () => {
      calls++;
      return new Response(null, { status: 503 });
    }) as typeof fetch,
    wait: async () => {
      controller.abort();
    },
  });
  await expect(run("Find docs", controller.signal)).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(calls).toBe(1);
});
