import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { eq, inArray } from "drizzle-orm";
import { createApprovedActionExecutor } from "../src/approvals/execute";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import {
  type ApprovalContinuation,
  withApprovalContext,
} from "../src/approvals/types";
import { createDatabase } from "../src/db/client";
import { agents, users } from "../src/db/schema";
import { createWorkflowEngine } from "../src/openduet/multiagent/engine";
import { createMultiAgentRoutes, workflowActivity } from "../src/openduet/multiagent/routes";
import { createAgentRunner } from "../src/openduet/multiagent/runners";
import { createMultiAgentRuntime } from "../src/openduet/multiagent/runtime";
import { createWorkflowStore } from "../src/openduet/multiagent/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `multiagent-${randomUUID()}`;
const owner = `${prefix}-owner`,
  other = `${prefix}-other`,
  bot = `${prefix}-bot`;
const scope = { ownerId: owner, botId: bot, threadId: "synthetic-thread" };
const store = createWorkflowStore(database);
const plan = {
  objective: "Synthetic test",
  tasks: [
    {
      id: "test",
      role: "operator" as const,
      objective: "Read synthetic marker",
      acceptance: ["Return marker"],
      dependsOn: [],
    },
  ],
};
beforeAll(async () => {
  await database.insert(users).values(
    [owner, other].map((id) => ({
      id,
      email: `${id}@example.test`,
      name: "Synthetic multi-agent test",
    })),
  );
  await database.insert(agents).values({
    id: bot,
    name: "Synthetic test",
    type: "built_in",
    configuration: {},
  });
});
afterAll(async () => {
  await database.delete(agents).where(eq(agents.id, bot));
  await database.delete(users).where(inArray(users.id, [owner, other]));
  await database.$client.close();
});
test("chat reviews the saved pending question once and never visits a supplied RSS link", async () => {
  const run = await store.create(
    scope,
    "pending-claims-chat",
    "synthetic-claim-run",
    {
      objective: "Revisar evidencia histórica",
      tasks: [
        {
          id: "research",
          role: "researcher",
          objective: "Comprobar una traza histórica",
          acceptance: ["Acreditar la consulta"],
          dependsOn: [],
        },
      ],
    },
  );
  await store.update(scope, run.id, (doc) => {
    doc.status = "failed";
    Object.assign(doc.tasks[0]!, {
      attempt: 1,
      status: "failed",
      outcome: {
        text: "Solo se conserva el enlace al feed https://openai.com/news/rss.xml",
        sources: [],
        evidence: [],
        artifacts: [],
      },
      checkpoint: {
        steps: 1,
        input: [],
        calls: [
          {
            id: "prior",
            name: "vertex_grounded_research",
            state: "completed",
            args: {},
            result: "{}",
          },
        ],
      },
      verdict: {
        accepted: false,
        feedback: "Falta la traza de origen.",
        pendingClaims: [
          {
            id: "original",
            statement: "La búsqueda original está documentada.",
            requiresOriginalTrace: true,
          },
        ],
      },
    });
  });
  const runtime = createMultiAgentRuntime({
    database,
    key: "synthetic",
    project: "synthetic",
    toolsFor: async () => [],
  });
  const tool = runtime
    .tools(scope, {
      initiator: { kind: "person" },
      input: {
        threadId: scope.threadId,
        runId: "pending-chat-turn",
        messages: [
          {
            id: "u",
            role: "user",
            content:
              "Verifica solo lo pendiente sin volver a consultar https://openai.com/news/rss.xml",
          },
        ],
      },
    })
    .find((t) => t.name === "review_pending_research_claims")!;
  const args = { workflowId: run.id, taskId: "research" };
  const reply = JSON.parse(await tool.execute(args));
  expect(reply.claims).toMatchObject([{ id: "original", status: "pending" }]);
  expect(JSON.parse(await tool.execute(args))).toEqual(reply);
  const task = (await store.get(scope, run.id)).tasks[0]!;
  expect(task.pendingResearchReviews).toHaveLength(1);
  expect(task.pendingResearchReviews?.[0]?.manifest.sourceUrls).toEqual([]);
  expect(task.pendingResearchReviews?.[0]?.evidence?.pages).toEqual([]);
  expect(task.attempt).toBe(1);
});

test("PostgreSQL creates one workflow for concurrent duplicate requests", async () => {
  const runs = await Promise.all(
    Array.from({ length: 5 }, () =>
      store.create(scope, "duplicate", "run", plan),
    ),
  );
  expect(new Set(runs.map((run) => run.id)).size).toBe(1);
});
test("a chat browser request persists the routed specialist and reuses its verified result after revocation", async () => {
  let visits = 0;
  let granted = true;
  const tool = {
    definition: {
      name: "computer_navigate",
      description: "Synthetic page visit",
      parameters: {},
    },
    execute: async () => {
      visits++;
      return { ok: true, title: "Fixture" };
    },
  };
  const runtime = createMultiAgentRuntime({
    database,
    project: "synthetic-project",
    key: "synthetic",
    toolsFor: async (_, task) =>
      task.role === "visual" && granted ? [tool] : [],
  });
  const offlineRunner = createAgentRunner({
    ownerId: owner,
    botId: bot,
    tools: async (task) => (task.role === "visual" && granted ? [tool] : []),
    research: async () => {
      throw new Error("Public research not requested");
    },
    call: async (model, _effort, body) => {
      expect(model).toBe("gpt-6.1-terra");
      const observed = (
        body.input as { type?: string; output?: string }[]
      ).some(
        (item) =>
          item.type === "function_call_output" &&
          item.output?.includes("Fixture"),
      );
      return {
        status: "completed",
        output: observed
          ? [
              {
                type: "message",
                content: [
                  {
                    type: "output_text",
                    text: JSON.stringify({
                      text: "Fixture",
                      evidence: ["Observed title"],
                      artifacts: [],
                    }),
                  },
                ],
              },
            ]
          : [
              {
                type: "function_call",
                call_id: "visit",
                name: "computer_navigate",
                arguments: '{"url":"https://example.test"}',
              },
            ],
      };
    },
  });
  const execute = runtime.engine.execute;
  runtime.engine.execute = (scope, id, _runner, _evaluator, ...options) =>
    execute(
      scope,
      id,
      offlineRunner,
      async (_task, outcome) => ({
        accepted: outcome.text === "Fixture",
        feedback: "Verified",
      }),
      ...options,
    );
  const launch = runtime
    .tools(scope, {
      initiator: { kind: "person" },
      input: {
        runId: "browser-routing",
        threadId: scope.threadId,
        messages: [
          {
            id: "person",
            role: "user",
            content: "Abre https://example.test y lee el título.",
          },
        ],
      },
    })
    .find((tool) => tool.name === "run_multi_agent_workflow")!;
  const sourceToolCallId = `chat-call-${prefix}`;
  const response = JSON.parse(await launch.execute(plan, { toolCallId: sourceToolCallId }));
  expect(response.status).toBe("completed");
  expect(response.tasks[0]).toMatchObject({
    role: "visual",
    model: "gpt-6.1-terra",
    outcome: { text: "Fixture" },
  });
  const saved = await store.get(scope, response.id);
  expect((await store.forToolCall(owner, sourceToolCallId))?.id).toBe(saved.id);
  expect(await store.forToolCall(other, sourceToolCallId)).toBeUndefined();
  expect(workflowActivity(saved).tasks[0]?.calls).toEqual([
    { id: expect.any(String), name: "computer_navigate", state: "completed" },
  ]);
  expect(saved.tasks[0]?.checkpoint?.calls).toHaveLength(1);
  expect(saved.tasks[0]?.requiredTools).toEqual(["computer_navigate"]);
  granted = false;
  expect(JSON.parse(await launch.execute(plan)).id).toBe(response.id);
  expect(visits).toBe(1);
});
test("PostgreSQL enforces ownership, conversation and lease fencing", async () => {
  const run = await store.create(scope, "fencing", "run", plan);
  await expect(
    store.get({ ...scope, ownerId: other }, run.id),
  ).rejects.toThrow();
  await expect(
    store.get({ ...scope, threadId: "elsewhere" }, run.id),
  ).rejects.toThrow();
  expect(await store.forOwner(other, run.id)).toBeUndefined();
  expect(await store.acquire(scope, run.id, "first")).toBe(true);
  expect(await store.acquire(scope, run.id, "second")).toBe(false);
  await expect(
    store.update(
      scope,
      run.id,
      (doc) => {
        doc.status = "completed";
      },
      "second",
    ),
  ).rejects.toThrow();
  await store.release(scope, run.id, "first");
});
test("PostgreSQL computer locks coordinate different workflow leases", async () => {
  expect(await store.acquireComputer(scope, "a")).toBe(true);
  expect(await store.acquireComputer(scope, "b")).toBe(false);
  expect(
    await store.acquireComputer(
      { ...scope, botId: "another-bot" },
      "other-bot",
    ),
  ).toBe(false);
  await store.releaseComputer(scope, "b");
  expect(await store.acquireComputer(scope, "b")).toBe(false);
  await store.releaseComputer(scope, "a");
  expect(await store.acquireComputer(scope, "b")).toBe(true);
  await store.releaseComputer(scope, "b");
});
test("approved writes serialize per document, independent documents proceed and concurrent reentry reuses the receipt", async () => {
  const write = "mcp__google-drive__update_sheet_range";
  const context = {
    input: { threadId: scope.threadId, runId: "test", messages: [] },
    initiator: { kind: "person" as const },
  };
  const pending = async (key: string, fileId: string) => {
    const run = await store.create(scope, key, "run", {
      ...plan,
      tasks: [{ ...plan.tasks[0], role: "productivity" }],
    });
    await store.update(scope, run.id, (doc) => {
      doc.status = "waiting";
      doc.tasks[0].status = "waiting";
      doc.tasks[0].checkpoint = {
        steps: 1,
        input: [],
        calls: [
          { id: "edit", name: write, args: { fileId }, state: "waiting" },
        ],
      };
    });
    return { workflowId: run.id, taskId: "test", callId: "edit" };
  };
  const a = await pending("document-a", "file-a");
  const b = await pending("document-b", "file-a");
  const c = await pending("document-c", "file-c");
  const inside = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const stalled = Promise.withResolvers<void>();
  const stale = Promise.withResolvers<void>();
  let effects = 0;
  let discoveries = 0;
  const runtime = createMultiAgentRuntime({
    database,
    key: "synthetic",
    project: "synthetic-project",
    toolsFor: async () => {
      if (++discoveries === 2) {
        stalled.resolve();
        await stale.promise;
      }
      return [
        {
          definition: {
            name: write,
            description: "",
            parameters: { type: "object" },
          },
          execute: async () => {
            if (++effects === 1) {
              inside.resolve();
              await release.promise;
            }
            return { id: "written" };
          },
        },
      ];
    },
  });
  const first = runtime.performAction(scope, a, context);
  await inside.promise;
  // A second caller for an independent workflow saw waiting before the first finished.
  const duplicate = runtime.performAction(scope, b, context);
  await stalled.promise;
  const queued = runtime.performAction(scope, b, context);
  try {
    await runtime.performAction(scope, c, context);
    expect(effects).toBe(2);
  } finally {
    release.resolve();
  }
  await first;
  try {
    await queued;
  } finally {
    stale.resolve();
  }
  await duplicate;
  expect(effects).toBe(3);
  expect(
    (await store.get(scope, b.workflowId)).tasks[0].checkpoint?.input.length,
  ).toBe(1);
});

test("completed work survives a new scheduler instance", async () => {
  const run = await store.create(scope, "restart", "run", plan);
  let calls = 0;
  const runner = async () => {
    calls++;
    return { text: "marker", evidence: ["marker"], artifacts: [] };
  };
  const evaluate = async () => ({ accepted: true, feedback: "ok" });
  await createWorkflowEngine(store).execute(scope, run.id, runner, evaluate);
  const resumed = await createWorkflowEngine(
    createWorkflowStore(database),
  ).execute(scope, run.id, runner, evaluate);
  expect(resumed.status).toBe("completed");
  expect(calls).toBe(1);
});
test("pending action uses stored arguments, pauses safely, and records completion once", async () => {
  let allowed = false,
    calls = 0;
  const runtime = createMultiAgentRuntime({
    database,
    key: "synthetic",
    project: "synthetic-project",
    toolsFor: async () => [
      {
        definition: {
          name: "computer_run_command",
          description: "synthetic",
          parameters: { type: "object" },
        },
        execute: async (args) => {
          expect(args).toEqual({ command: "synthetic-read" });
          if (!allowed)
            throw new HeadlessToolSuspension("Awaiting approval", {
              kind: "approval",
              requestId: "test",
            });
          calls++;
          return { exitCode: 0, stdout: "MARKER" };
        },
      },
    ],
  });
  const run = await store.create(scope, "action", "run", plan);
  await store.update(scope, run.id, (doc) => {
    doc.status = "waiting";
    doc.tasks[0].status = "waiting";
    doc.tasks[0].checkpoint = {
      input: [],
      steps: 1,
      calls: [
        {
          id: "call",
          name: "computer_run_command",
          args: { command: "synthetic-read" },
          state: "waiting",
        },
      ],
    };
  });
  const ref = { workflowId: run.id, taskId: "test", callId: "call" };
  const context = {
    input: { threadId: scope.threadId, runId: "run", messages: [] },
    initiator: { kind: "person" as const },
  };
  await expect(
    runtime.performAction(scope, ref, context),
  ).rejects.toBeInstanceOf(HeadlessToolSuspension);
  expect(
    (await store.get(scope, run.id)).tasks[0].checkpoint?.calls[0].state,
  ).toBe("waiting");
  await expect(
    runtime.performAction({ ...scope, ownerId: other }, ref, context),
  ).rejects.toThrow();
  await expect(
    runtime.performAction(
      scope,
      { ...ref, args: { command: "different" } },
      context,
    ),
  ).rejects.toThrow();
  allowed = true;
  await runtime.performAction(scope, ref, context);
  await runtime.performAction(scope, ref, context);
  expect(
    (await store.get(scope, run.id)).tasks[0].checkpoint?.calls[0]
      .resumedFromApprovalWait,
  ).toBe(true);
  await store.update(scope, run.id, (doc) => {
    doc.status = "completed";
  });
  await runtime.performAction(scope, ref, context);
  expect(calls).toBe(1);
  expect(
    (await store.get(scope, run.id)).tasks[0].checkpoint?.input[0].type,
  ).toBe("function_call_output");
});
test("workflow API hides another owner's runs and restricts paid model checks to admins", async () => {
  const runtime = createMultiAgentRuntime({
    database,
    key: "synthetic",
    project: "synthetic-project",
    toolsFor: async () => [],
  });
  const run = await store.create(scope, "routes", "run", plan);
  const app = createMultiAgentRoutes(runtime, async (c, next) => {
    c.set("actor", { id: other, email: "other@example.test", role: "user" });
    await next();
  });
  expect((await app.request(`/${run.id}`)).status).toBe(404);
  expect(
    (await app.request(`/${run.id}/cancel`, { method: "POST" })).status,
  ).toBe(404);
  expect((await app.request("/models/check", { method: "POST" })).status).toBe(
    403,
  );
});

test("workflow list and chat status keep claim citations without resending the full research evidence", async () => {
  const runtime = createMultiAgentRuntime({
    database,
    key: "synthetic",
    project: "synthetic-project",
    toolsFor: async () => [],
  });
  const run = await store.create(scope, "compact-research", "run", plan);
  const url = "https://openai.com/index/synthetic-test";
  const stamp = "2026-01-01T00:00:00.000Z";
  const quote = "The feature is available.";
  const reason = "Verified by a saved page.";
  await store.update(scope, run.id, (doc) => {
    doc.tasks[0]!.pendingResearchReviews = [
      {
        manifest: {
          requestKey: "local",
          expectedEvidenceDigest: "f".repeat(64),
          claims: [
            {
              id: "feature",
              statement: "The feature is available.",
              status: "pending",
            },
          ],
          sourceUrls: [url],
        },
        createdAt: stamp,
        completedAt: stamp,
        phase: "completed",
        pendingClaimIds: ["feature"],
        evidence: {
          version: 1,
          queries: ["original search terms"],
          grounding: [],
          supports: [],
          pages: [
            {
              requestedUrl: url,
              directUrl: url,
              status: "read",
              retrievedAt: stamp,
              links: [
                { url: "https://openai.com/another", title: "Outgoing link" },
              ],
              passages: [
                { text: quote },
                { text: "Unrelated uncited passage." },
              ],
            },
          ],
        },
        findings: [
          {
            id: "feature",
            status: "confirmed",
            reason,
            citations: [{ url, quote, retrievedAt: stamp }],
          },
        ],
      },
    ];
  });
  const app = createMultiAgentRoutes(runtime, async (c, next) => {
    c.set("actor", { id: owner, email: "owner@example.test", role: "user" });
    await next();
  });
  const full = await (await app.request(`/${run.id}`)).json();
  const listed = (await (await app.request("/")).json()).runs.find(
    (w: { id: string }) => w.id === run.id,
  );
  const get = runtime
    .tools(scope, {
      initiator: { kind: "person" },
      input: { runId: "test-status", threadId: scope.threadId, messages: [] },
    })
    .find((t) => t.name === "get_multi_agent_workflow")!;
  const status = JSON.parse(await get.execute({ workflowId: run.id }));
  expect(status).toEqual(listed);
  const { pendingResearchReviews: detailReviews, ...detailTask } =
    full.tasks[0];
  const { pendingResearchReviews: summaryReviews, ...summaryTask } =
    listed.tasks[0];
  expect(detailTask).toEqual(summaryTask);
  expect(detailReviews[0].evidence.queries).toEqual(["original search terms"]);
  expect(detailReviews[0].evidence.pages[0].passages[1].text).toBe(
    "Unrelated uncited passage.",
  );
  expect(summaryReviews[0].evidence).toBeUndefined();
  expect(summaryReviews[0].directUrls).toEqual([url]);
  expect(summaryReviews[0].findings).toEqual(detailReviews[0].findings);
  expect(summaryReviews[0].phase).toBe("completed");
  expect(summaryReviews[0].pendingClaimIds).toEqual(["feature"]);
  expect(JSON.stringify(status)).not.toContain("Unrelated uncited passage.");
  expect(JSON.stringify(status)).not.toContain("Outgoing link");
  expect(JSON.stringify(status)).not.toContain("original search terms");
});

test("model checks acknowledge immediately instead of holding a provider-length HTTP request", async () => {
  const runtime = createMultiAgentRuntime({
    database,
    key: "synthetic",
    project: "synthetic-project",
    toolsFor: async () => [],
  });
  let release = () => {};
  const pending = new Promise<never[]>((resolve) => {
    release = () => resolve([]);
  });
  runtime.readiness.check = () => pending;
  runtime.readiness.running = () => true;
  const app = createMultiAgentRoutes(runtime, async (c, next) => {
    c.set("actor", { id: owner, email: "admin@example.test", role: "admin" });
    await next();
  });
  try {
    const response = await app.request("/models/check", { method: "POST" });
    expect(response.status).toBe(202);
    expect((await response.json()).checking).toBe(true);
  } finally {
    release();
  }
});

test.each(["operator", "productivity"] as const)(
  "native Allow once validates and resumes %s exactly once; office does not reserve the shared computer",
  async (role) => {
    const parentCall = `parent-call-${role}`;
    const actionTool =
      role === "productivity"
        ? "mcp__excel-live__write_range"
        : "computer_write_file";
    const approvals = createApprovalStore(database);
    await approvals.setEnabled(owner, true);
    const service = createApprovalService(approvals);
    let effects = 0;
    const runtime = createMultiAgentRuntime({
      database,
      key: "synthetic",
      project: "synthetic-project",
      toolsFor: async () => [
        {
          definition: {
            name: actionTool,
            description: "synthetic write",
            parameters: { type: "object" },
          },
          execute: async (args) => {
            const permit = await service.gate({
              actorId: owner,
              botId: bot,
              toolRef:
                role === "productivity"
                  ? "excel-live/write_range"
                  : "computer/write_file",
              effect: "write",
              scope: "synthetic-file",
              args,
            });
            if (permit && "replay" in permit) return permit.replay;
            effects++;
            const result = { written: true };
            await permit?.complete(result);
            return result;
          },
        },
      ],
    });
    const run = await store.create(scope, `native-approval-${role}`, "run", {
      ...plan,
      tasks: plan.tasks.map((task) => ({ ...task, role })),
    });
    await store.update(scope, run.id, (doc) => {
      doc.status = "waiting";
      doc.tasks[0].status = "waiting";
      doc.tasks[0].checkpoint = {
        input: [],
        steps: 1,
        calls: [
          {
            id: "nested-call",
            name: actionTool,
            args: { path: "test.txt", content: "synthetic" },
            state: "waiting",
          },
        ],
      };
    });
    const args = { workflowId: run.id, taskId: "test", callId: "nested-call" };
    const snapshot: ApprovalContinuation = {
      runId: `native-run-${role}`,
      threadId: scope.threadId,
      toolCallId: parentCall,
      toolName: "perform_workflow_action",
      args,
      messages: [
        { id: "u", role: "user", content: "Write the synthetic fixture" },
        {
          id: "a",
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: parentCall,
              type: "function",
              function: {
                name: "perform_workflow_action",
                arguments: JSON.stringify(args),
              },
            },
          ],
        },
      ],
      state: {},
      context: [],
      forwardedProps: {},
      initiator: { kind: "person" },
    };
    const context = {
      input: {
        runId: snapshot.runId,
        threadId: snapshot.threadId,
        messages: snapshot.messages,
      },
      initiator: { kind: "person" as const },
    };
    const otherComputerLease =
      role === "productivity" ? randomUUID() : undefined;
    if (otherComputerLease)
      expect(await store.acquireComputer(scope, otherComputerLease)).toBe(true);
    try {
      await expect(
        withApprovalContext(snapshot, () =>
          runtime.performAction(scope, args, context),
        ),
      ).rejects.toBeInstanceOf(HeadlessToolSuspension);
      expect(effects).toBe(0);
      const request = (await approvals.list(owner)).find(
        (item) => item.action.toolCallId === parentCall,
      );
      expect(request).toBeDefined();
      const execute = createApprovedActionExecutor({
        sourceFor: async () => ({ channelId: "synthetic" }),
        gate: service.gate,
        computerTools: async () => [],
        hostTools: () => [],
        callTool: async () => {
          throw new Error("unexpected connector");
        },
        credentialActorFor: async () => owner,
        coordinationCall: async () => null,
        answer: (r) => r.text,
        privateShareToolRef: "private/share",
        refusalMarker: "Refused.",
        personInitiator: { kind: "person" },
        workflowAction: () => runtime.performAction(scope, args, context),
      });
      const captured = await service.validateReentry(request!.action, () =>
        execute(request!.action),
      );
      expect(captured.actionDigest).toBe(request!.action.actionDigest);
      expect(
        (await store.get(scope, run.id)).tasks[0].checkpoint?.calls[0].state,
      ).toBe("waiting");
      await service.decide(owner, request!.id, "allow_once");
      let continued = 0;
      const deps = {
        validate: (action: typeof captured) =>
          service.validateReentry(action, () => execute(action)),
        execute,
        continue: async () => {
          continued++;
        },
      };
      await service.resume(owner, request!.id, deps);
      await service.resume(owner, request!.id, deps);
      expect(effects).toBe(1);
      expect(continued).toBe(1);
      expect(
        (await store.get(scope, run.id)).tasks[0].checkpoint?.calls[0].state,
      ).toBe("completed");
    } finally {
      if (otherComputerLease)
        await store.releaseComputer(scope, otherComputerLease);
    }
  },
);
