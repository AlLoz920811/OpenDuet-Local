import { expect, test } from "bun:test";
import type { HeadlessTool } from "@openbot/toolkit/headless-tools";
import type { Database } from "../src/db/client";
import { checkAcceptance } from "../src/openduet/multiagent/acceptance";
import {
  type Task,
  type Workflow,
  WorkflowWaiting,
} from "../src/openduet/multiagent/contracts";
import {
  checkDelegationCapabilities,
  routeDelegation,
} from "../src/openduet/multiagent/delegation";
import { createAgentRunner } from "../src/openduet/multiagent/runners";
import { createMultiAgentRuntime } from "../src/openduet/multiagent/runtime";
import { newWorkflow } from "../src/openduet/multiagent/store";

const scope = {
  ownerId: "test-owner",
  botId: "test-bot",
  threadId: "test-thread",
};
function task(role: Task["role"], changes: Partial<Task> = {}): Task {
  return {
    id: "step",
    role,
    objective: "Retrieve requested evidence",
    acceptance: ["Observed result"],
    dependsOn: [],
    ...changes,
  };
}
function tool(name: string, hidden = false): HeadlessTool {
  return {
    definition: { name, description: name, parameters: {} },
    hidden,
    execute: async () => {
      throw new Error("Delegation must not execute tools");
    },
  };
}

test("the chat workflow routes a legacy browser assignment and reuses its identity after a grant is revoked", async () => {
  let granted = true;
  const catalogRoles: string[] = [];
  const rows = new Map<string, Workflow>();
  const runtime = createMultiAgentRuntime({
    database: {} as Database,
    project: "synthetic-project",
    key: "synthetic",
    toolsFor: async (_, task) => {
      catalogRoles.push(task.role);
      return task.role === "visual" && granted
        ? [tool("computer_navigate")]
        : [];
    },
  });
  runtime.store.byRequestKey = async (_, key) => rows.get(key);
  runtime.store.create = async (scope, key, source, plan) => {
    const row = newWorkflow(scope, source, plan);
    rows.set(key, row);
    return row;
  };
  runtime.engine.execute = async (_, id) => {
    const row = [...rows.values()].find((item) => item.id === id)!;
    row.status = "completed";
    return row;
  };
  const launch = runtime
    .tools(scope, {
      initiator: { kind: "person" },
      input: {
        threadId: scope.threadId,
        runId: "request",
        messages: [
          {
            role: "user",
            id: "msg",
            content: "Abre https://example.test y dime el título.",
          },
        ],
      },
    })
    .find((tool) => tool.name === "run_multi_agent_workflow")!;
  const original = { objective: "Observe title", tasks: [task("operator")] };
  const first = JSON.parse(await launch.execute(original));
  expect(first.tasks[0].role).toBe("visual");
  expect(first.tasks[0].model).toBe("gpt-6.1-terra");
  expect([...rows.values()][0]?.tasks[0]?.requiredTools).toEqual([
    "computer_navigate",
  ]);
  granted = false;
  expect(JSON.parse(await launch.execute(original)).id).toBe(first.id);
  expect(catalogRoles).toEqual(["visual"]);
  await expect(
    launch.execute({ ...original, objective: "A new check" }),
  ).rejects.toThrow("computer_navigate");
  expect(rows.size).toBe(1);
});

test("a multi-step legacy browser request has one identifiable visual retrieval step", () => {
  const request = "Usa el navegador para verificar el título.";
  const retrieve = task("operator", { id: "retrieve" });
  const summarize = task("memory", {
    id: "summarize",
    dependsOn: ["retrieve"],
  });
  const routed = routeDelegation(
    { objective: request, tasks: [retrieve, summarize] },
    request,
  );
  expect(routed.tasks[0]).toMatchObject({
    id: "retrieve",
    role: "visual",
    requiredTools: ["computer_navigate"],
  });
  expect(routed.tasks[1]).toEqual(summarize);
  expect(() =>
    routeDelegation(
      {
        objective: request,
        tasks: [retrieve, task("operator", { id: "other" })],
      },
      request,
    ),
  ).toThrow("separate explicit task");
});

test("public research uses its native operation without receiving any specialist connector or private predecessor", async () => {
  const request = "Busca en fuentes públicas las especificaciones publicadas.";
  const publicTask = routeDelegation(
    { objective: request, tasks: [task("operator")] },
    request,
  );
  expect(publicTask.tasks[0]).toMatchObject({
    role: "researcher",
    requiredTools: ["googleSearch"],
  });
  const noConnectors = async () => {
    throw new Error("The public researcher never loads connectors");
  };
  await checkDelegationCapabilities(publicTask, noConnectors, true);
  await expect(
    checkDelegationCapabilities(publicTask, noConnectors, false),
  ).rejects.toThrow("googleSearch");
  const dependent = task("operator", {
    id: "public",
    requiredTools: ["googleSearch"],
    dependsOn: ["private"],
  });
  expect(() =>
    routeDelegation(
      {
        objective: request,
        tasks: [task("productivity", { id: "private" }), dependent],
      },
      request,
    ),
  ).toThrow("independent");
  expect(() =>
    routeDelegation(
      {
        objective: "Review mail",
        tasks: [task("operator", { requiredTools: ["googleSearch"] })],
      },
      "Lee mis correos",
    ),
  ).toThrow("public question");
  expect(() =>
    routeDelegation(
      {
        objective: request,
        tasks: [task("visual", { requiredTools: ["computer_click"] })],
      },
      request,
    ),
  ).toThrow("Separate");
});

test("plugin refs, host aliases and proof requirements are checked against callable and visible operations", async () => {
  const plan = routeDelegation(
    {
      objective: "Check artifacts",
      tasks: [
        task("productivity", {
          id: "calendar",
          requiredTools: [
            "google-calendar/list_events",
            "mcp__google-calendar__list_events",
          ],
          checks: [
            {
              kind: "observed_id",
              tool: "mcp__google-calendar__list_events",
              field: "id",
              expected: "fixture",
            },
          ],
        }),
        task("auditor", {
          id: "host",
          requiredTools: ["host-access/read_file"],
        }),
        task("developer", {
          id: "file",
          checks: [{ kind: "file_exists", path: "/work/example" }],
        }),
      ],
    },
    "Check artifacts",
  );
  expect(plan.tasks.map((task) => task.requiredTools)).toEqual([
    ["mcp__google-calendar__list_events"],
    ["host_read_file"],
    ["computer_read_file"],
  ]);
  const catalog = async (task: Task) =>
    (task.requiredTools ?? []).map((name) => tool(name));
  await checkDelegationCapabilities(plan, catalog, true);
  await expect(
    checkDelegationCapabilities(
      plan,
      async (task) =>
        task.role === "developer"
          ? [tool("computer_read_file", true)]
          : catalog(task),
      true,
    ),
  ).rejects.toThrow("computer_read_file");
  expect(() =>
    routeDelegation(
      {
        objective: "Collect ID",
        tasks: [
          task("researcher", {
            checks: [
              {
                kind: "observed_id",
                tool: "googleSearch",
                field: "id",
                expected: "fixture",
              },
            ],
          }),
        ],
      },
      "",
    ),
  ).toThrow("structured receipt");
});

test("a revoked pending specialist capability pauses before model use; recorded successful receipts can be reused", async () => {
  let modelCalls = 0;
  const run = createAgentRunner({
    ...scope,
    tools: async () => [],
    call: async () => {
      modelCalls++;
      return {
        status: "completed",
        output: [
          {
            type: "message",
            content: [
              {
                type: "output_text",
                text: JSON.stringify({
                  text: "Recovered evidence",
                  artifacts: [],
                  evidence: ["saved"],
                }),
              },
            ],
          },
        ],
      };
    },
    research: async () => {
      throw new Error("Research not requested");
    },
  });
  const original = task("visual", {
    requiredTools: ["computer_navigate"],
    acceptance: [],
    checks: [
      {
        kind: "observed_id",
        tool: "computer_navigate",
        field: "id",
        expected: "fixture",
      },
    ],
  });
  const state = newWorkflow(scope, "request", {
    objective: original.objective,
    tasks: [original],
  }).tasks[0]!;
  const input = {
    task: state,
    dependencies: [],
    checkpoint: async () => {},
    signal: new AbortController().signal,
  };
  await expect(run(input)).rejects.toBeInstanceOf(WorkflowWaiting);
  state.checkpoint = {
    input: [],
    steps: 1,
    calls: [
      {
        name: "computer_navigate",
        id: "call",
        args: { url: "https://example.test" },
        state: "completed",
      },
    ],
  };
  const outcome = { text: "Fixture", artifacts: [], evidence: [] };
  for (const failure of [
    { ok: false },
    { success: false },
    { status: "error" },
    { state: "REJECTED" },
    { statusCode: 403 },
  ]) {
    state.checkpoint.calls[0]!.result = JSON.stringify({
      id: "fixture",
      ...failure,
    });
    await expect(run(input)).rejects.toBeInstanceOf(WorkflowWaiting);
    expect(checkAcceptance(state, outcome)?.accepted).toBe(false);
  }
  expect(modelCalls).toBe(0);
  state.checkpoint.calls[0]!.result =
    '{"ok":true,"id":"fixture","title":"Fixture"}';
  expect(checkAcceptance(state, outcome)?.accepted).toBe(true);
  expect((await run(input)).text).toBe("Recovered evidence");
  expect(modelCalls).toBe(1);
});
