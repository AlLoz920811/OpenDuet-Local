import { expect, test } from "bun:test";
import type { HeadlessTool } from "@openbot/toolkit/headless-tools";
import type { Database } from "../src/db/client";
import { checkAcceptance } from "../src/openduet/multiagent/acceptance";
import {
  gemini4Enabled,
  type Task,
  type Workflow,
  WorkflowWaiting,
} from "../src/openduet/multiagent/contracts";
import {
  checkDelegationCapabilities,
  missingRequiredTools,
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
  const previousBase = process.env.OPENAI_BASE_URL;
  let runtime: ReturnType<typeof createMultiAgentRuntime>;
  try {
    process.env.OPENAI_BASE_URL = "https://fixture.invalid/openai/v1";
    runtime = createMultiAgentRuntime({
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
  } finally {
    if (previousBase === undefined) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = previousBase;
  }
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
  expect(first.tasks[0].model).toBe(gemini4Enabled ? "gemini-4-neon" : "gpt-6.1-terra");
  expect([...rows.values()][0]?.tasks[0]?.requiredTools).toEqual([
    "computer_navigate",
  ]);
  granted = false;
  expect(JSON.parse(await launch.execute(original)).id).toBe(first.id);
  expect(catalogRoles).toEqual(["visual"]);
  const blocked = JSON.parse(await launch.execute({ ...original, objective: "A new check" }));
  expect(blocked).toMatchObject({
    status: "not_delegated", role: "visual", missingTools: ["computer_navigate"],
  });
  expect(rows.size).toBe(1);
});

test("the requested Guion assignment is retained until consent, even if the planner prefers Visual", () => {
  const objective = "Asigna a Guion la inspección de la página abierta en el navegador";
  const routed = routeDelegation({objective, tasks:[task("visual")]}, objective);
  expect(routed.tasks[0]?.role).toBe("guionista");
  expect(routed.tasks[0]?.requiredTools).toEqual(["computer_snapshot"]);
});

test("an authorized visual inspection reuses its observation after restart or evaluator correction", async () => {
  const t = task("visual", { requiredTools:["computer_snapshot"] });
  const current = newWorkflow(scope, "request", {objective:t.objective, tasks:[t]}, "call", t.id).tasks[0]!;
  let inspected = 0;
  const run = createAgentRunner({ ...scope,
    tools: async () => [{ ...tool("computer_snapshot"), execute: async () => {
      inspected++; return JSON.stringify({ok:true, title:"Página de prueba", url:"about:blank", snapshotId:7, elements:[]});
    }}],
    call: async (_model,_effort,body) => {
      expect(body.tools ?? []).toHaveLength(0);
      return {status:"completed", output:[{type:"message", content:[{type:"output_text",
        text:JSON.stringify({text:"Página de prueba", evidence:["Observación 7"],artifacts:[]})}]}]};
    },
    research: async () => { throw new Error("unexpected research"); }
  });
  const input = {task:current,dependencies:[],signal:new AbortController().signal,
    checkpoint: async (state: NonNullable<typeof current.checkpoint>) => { current.checkpoint = structuredClone(state); }};
  await run(input);
  delete current.checkpoint!.final;
  await run(input);
  expect(inspected).toBe(1);
  expect(current.checkpoint?.calls).toHaveLength(1);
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

test("a bare operation binds to the Animator's one visible grant for execution and receipt checks", async () => {
  const video = "mcp__higgsfield__generate_video";
  const plan = routeDelegation({
    objective: "Animate a clip",
    tasks: [task("animador", {
      requiredTools: ["generate_video", "higgsfield/generate_video"],
      acceptance: [],
      checks: [{ kind: "observed_id", tool: "generate_video", field: "jobId", expected: "job-1" }],
    })],
  }, "");
  const bound = await checkDelegationCapabilities(plan, async ({ role }) => {
    expect(role).toBe("animador");
    return [tool(video), tool("mcp__other__generate_video", true)];
  }, false);
  const state = newWorkflow(scope, "request", bound).tasks[0]!;
  expect(state.requiredTools).toEqual([video]);
  expect(state.checks?.[0]).toMatchObject({ tool: video });
  const changedCatalog = [tool("mcp__other__generate_video")];
  expect(missingRequiredTools(state, changedCatalog)).toEqual([video]);
  state.checkpoint = { steps: 1, input: [], calls: [
    { id: "one", name: video, args: {}, state: "completed", result: '{"jobId":"job-1"}' },
  ] };
  expect(missingRequiredTools(state, changedCatalog)).toEqual([]);
  expect(checkAcceptance(state, { text: "Generated", evidence: [], artifacts: [] })?.accepted).toBe(true);
});

test("ambiguous, hidden and explicitly unavailable operations stay blocked in their own role", async () => {
  const video = "mcp__higgsfield__generate_video";
  const other = "mcp__other__generate_video";
  const check = (name: string, tools: HeadlessTool[]) => checkDelegationCapabilities(
    routeDelegation({ objective: "Animate", tasks: [task("animador", { requiredTools: [name] })] }, ""),
    async () => tools, false);
  await expect(check("generate_video", [tool(video), tool(other)])).rejects.toMatchObject({
    ambiguousTools: ["generate_video"], missingTools: ["generate_video"],
  });
  await expect(check("generate_video", [tool(video, true)])).rejects.toMatchObject({
    ambiguousTools: [], missingTools: ["generate_video"],
  });
  await expect(check("higgsfield/generate_video", [tool(other)])).rejects.toMatchObject({
    missingTools: [video],
  });
  await expect(check("host-access/read_file", [tool("mcp__other__host_read_file")])).rejects.toMatchObject({
    missingTools: ["host_read_file"],
  });
});

test("browser tab counting cannot be downgraded to a window count by the planner", async () => {
  const request = "Cuenta las pestañas abiertas del navegador.";
  const plan = routeDelegation({ objective: request, tasks: [task("visual", { objective: "Listar ventanas" })] }, request);
  expect(plan.tasks[0].requiredTools).toContain("computer_tabs");
  await expect(checkDelegationCapabilities(plan, async () => [], false)).rejects.toThrow("computer_tabs");
  expect(routeDelegation({ objective: "Excel", tasks: [task("visual")] }, "Cuenta las pestañas de Excel.").tasks[0].requiredTools ?? []).not.toContain("computer_tabs");
});

test("read-only modeling advice requires a real connector receipt before independent review", () => {
  const question = "En solo lectura, comprueba el conector 3D y recomienda una primitiva.";
  const assignment = routeDelegation({ objective: question, tasks: [task("modelador", { objective: question })] }, question).tasks[0];
  const current = { ...assignment, attempt: 1, status: "reviewing" as const };
  const result = { text: "Recomiendo una esfera UV por sus paralelos y meridianos.", evidence: [], artifacts: [] };
  expect(current.requiredTools).toContain("mcp__blender-local__status");
  expect(checkAcceptance(current, result)?.accepted).toBe(false);
  expect(checkAcceptance({ ...current, checkpoint: { steps: 1, input: [], calls: [
    { id: "one", name: "mcp__blender-local__status", args: {}, state: "completed", result: '{"blenderAvailable":true}' },
  ] } }, result)).toBeUndefined();
});
