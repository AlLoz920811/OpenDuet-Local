import { expect, test } from "bun:test";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import type { Database } from "../src/db/client";
import {
  agentModels,
  gemini4Enabled,
  type Checkpoint,
  planSchema,
  type Task,
  WorkflowWaiting,
} from "../src/openduet/multiagent/contracts";
import { openDuetModels } from "../src/openduet/model-selection";
import { createWorkflowEngine } from "../src/openduet/multiagent/engine";
import { createOrchestrationCall } from "../src/openduet/multiagent/orchestration-call";
import {
  assignedMotionSkills,
  createMotionSkillTools,
  motionDelegationGuidance,
  motionProfiles,
  motionRoles,
  type MotionSkill,
} from "../src/openduet/multiagent/motion";
import {
  createAgentRunner,
  roleAllowsTool,
} from "../src/openduet/multiagent/runners";
import { createMultiAgentRuntime } from "../src/openduet/multiagent/runtime";
import {
  newWorkflow,
  type WorkflowStore,
} from "../src/openduet/multiagent/store";
import { toolNameFor } from "../src/plugins/plugin-store/model";
import { WINDOWS_TOOLS } from "../src/plugins/windows-desktop";

const scope = {
  ownerId: "motion-test",
  botId: "motion-test",
  threadId: "motion-test",
};
const task = (role: Task["role"], dependsOn: string[] = []): Task => ({
  id: role,
  role,
  objective: role,
  acceptance: ["Return observed skill inventory"],
  dependsOn,
});
const skill = (slug: string): MotionSkill => ({
  slug,
  title: slug,
  summary: "Synthetic skill",
  instructions: "Synthetic procedural guidance.",
});
const response = (value: unknown) => ({
  status: "completed",
  output: [
    {
      type: "message",
      content: [{ type: "output_text", text: JSON.stringify(value) }],
    },
  ],
});

test("Motion Creative plan admits all twelve profiles but rejects oversized, cyclic and unknown-role plans", () => {
  const tasks = motionRoles.map((role, index) =>
    task(role, index ? [motionRoles[index - 1]!] : []),
  );
  expect(
    planSchema.parse({ objective: "Motion website", tasks }).tasks,
  ).toHaveLength(12);
  expect(
    planSchema.safeParse({
      objective: "x",
      tasks: Array.from({ length: 17 }, (_, index) => ({
        ...task("auxiliar"),
        id: `t${index}`,
      })),
    }).success,
  ).toBe(false);
  expect(
    planSchema.safeParse({
      objective: "x",
      tasks: [task("director", ["auditor"]), task("auditor", ["director"])],
    }).success,
  ).toBe(false);
  expect(
    planSchema.safeParse({
      objective: "x",
      tasks: [{ ...task("director"), role: "unregistered" }],
    }).success,
  ).toBe(false);
  expect(motionDelegationGuidance).toContain("explicit DAG");
  expect(motionDelegationGuidance).toContain("Director never spawns workers");
});

test("each Motion Creative profile keeps its agreed model and reasoning level", () => {
  const expected = gemini4Enabled ? {
    director: ["gemini-4-argon", "high"], guionista: ["gemini-4-argon", "medium"],
    modelador: ["gemini-4-neon", "high"], artista: ["gemini-4-neon", "medium"],
    tecnico_render: ["gemini-4-hydrogen", "medium"],
    animador: ["gemini-4-neon", "medium"], disenador: ["gemini-4-neon", "medium"],
    optimizador: ["gemini-4-neon", "medium"], publicador: ["gemini-4-hydrogen", "medium"],
    programador: ["gemini-4-neon", "high"], auditor: ["gemini-4-carbon", "high"],
    auxiliar: ["gemini-4-hydrogen", "low"],
  } : {
    director: [openDuetModels.sol, "high"],
    guionista: [openDuetModels.sol, "high"],
    modelador: [openDuetModels.sol, "high"],
    artista: ["gpt-6.1-terra", "high"],
    tecnico_render: ["gpt-6-luna", "medium"],
    animador: ["gpt-6.1-terra", "high"],
    disenador: ["gpt-6.1-terra", "high"],
    optimizador: [openDuetModels.sol, "medium"],
    publicador: [openDuetModels.sol, "medium"],
    programador: [openDuetModels.sol, "xhigh"],
    auditor: [openDuetModels.astra, "high"],
    auxiliar: ["gpt-6-luna", "medium"],
  };
  for (const role of motionRoles)
    expect([agentModels[role].model, agentModels[role].effort]).toEqual(
      expected[role],
    );
});

test("Motion Creative permissions reject cross-profile tools, unregistered connectors and recursive delegation", () => {
  for (const role of motionRoles) {
    expect(roleAllowsTool(role, "run_multi_agent_workflow")).toBe(false);
    expect(roleAllowsTool(role, "send_email", true, "gmail/send_email")).toBe(
      false,
    );
    expect(
      roleAllowsTool(
        role,
        "computer_run_command",
        false,
        "untrusted/computer_run_command",
      ),
    ).toBe(false);
    expect(roleAllowsTool(role, "motion_read_skill")).toBe(true);
  }
  for (const role of ["director", "auditor", "auxiliar"] as const) {
    expect(roleAllowsTool(role, "computer_write_file")).toBe(false);
    expect(roleAllowsTool(role, "computer_run_command")).toBe(false);
  }
  for (const role of [
    "modelador",
    "animador",
    "optimizador",
    "programador",
    "publicador",
  ] as const)
    expect(roleAllowsTool(role, "computer_run_command")).toBe(true);
  expect(
    roleAllowsTool(
      "programador",
      "host_run_command",
      false,
      "host-access/run_command",
    ),
  ).toBe(true);
  expect(
    roleAllowsTool(
      "auditor",
      "host_run_command",
      false,
      "host-access/run_command",
    ),
  ).toBe(false);
  expect(
    roleAllowsTool(
      "director",
      "host_read_file",
      false,
      "host-access/read_file",
    ),
  ).toBe(true);
  expect(
    roleAllowsTool(
      "director",
      "host_write_file",
      false,
      "host-access/write_file",
    ),
  ).toBe(false);
  expect(roleAllowsTool("publicador", "azure_query_resources")).toBe(true);
  expect(roleAllowsTool("publicador", "azure_test_resource_group")).toBe(false);
  const blenderCreate = "blender-local/create_scene";
  expect(
    roleAllowsTool(
      "modelador",
      toolNameFor(blenderCreate),
      false,
      blenderCreate,
    ),
  ).toBe(true);
  expect(
    roleAllowsTool("auditor", toolNameFor(blenderCreate), false, blenderCreate),
  ).toBe(false);
  expect(roleAllowsTool("artista", "computer_run_command")).toBe(false);
  const ref = `windows-desktop/${WINDOWS_TOOLS[0]!.name}`;
  expect(roleAllowsTool("modelador", toolNameFor(ref), false, ref)).toBe(true);
  expect(roleAllowsTool("modelador", "forged-name", false, ref)).toBe(false);
  expect(roleAllowsTool("director", toolNameFor(ref), false, ref)).toBe(false);
});

test("skills are the intersection of assignment and current grants, including revocation", async () => {
  let grants = [
    skill("cinematic-storyboard"),
    skill("blender-motion-graphics"),
    skill("unrelated-private-skill"),
  ];
  expect(
    assignedMotionSkills("guionista", grants).map((item) => item.slug),
  ).toEqual(["cinematic-storyboard"]);
  const tools = createMotionSkillTools("guionista", async () => grants);
  const inventory = JSON.parse(String(await tools[0]!.execute({})));
  expect(inventory.skills.map((item: MotionSkill) => item.slug)).toEqual([
    "cinematic-storyboard",
  ]);
  expect(inventory.missing).toContain("codex-pdf-pdf");
  await expect(
    tools[1]!.execute({ slug: "blender-motion-graphics" }),
  ).rejects.toThrow("not assigned and granted");
  expect(
    String(await tools[1]!.execute({ slug: "cinematic-storyboard" })),
  ).toContain("Synthetic procedural guidance");
  grants = [];
  await expect(
    tools[1]!.execute({ slug: "cinematic-storyboard" }),
  ).rejects.toThrow("not assigned and granted");
});

test("Publicador diagnostics include only its gated Azure tools and granted resource skill", async () => {
  const oldBase = process.env.OPENAI_BASE_URL;
  process.env.OPENAI_BASE_URL = "https://synthetic.example.test/openai/v1";
  let computerAllowed = true;
  try {
    const runtime = createMultiAgentRuntime({
      // This diagnostic never creates/reads a workflow or makes a provider call.
      database: {} as Database,
      key: "synthetic-not-a-real-key",
      project: "synthetic-project",
      toolsFor: async () => [],
      specialistSkillsFor: async () => [
        skill("codex-azure-resource-lookup"),
        skill("codex-azure-cost"),
      ],
      availableToolsFor: async () =>
        computerAllowed
          ? [
              "azure_list_skills",
              "azure_read_skill",
              "azure_query_resources",
              "azure_query_costs",
              "azure_test_resource_group",
            ].map((name) => ({ name }))
          : [],
    });
    const profiles = await runtime.profileAssignments(
      scope.ownerId,
      scope.botId,
    );
    const publisher = profiles.find(
      (profile) => profile.role === "publicador",
    )!;
    expect(
      publisher.tools
        .filter((tool) => tool.name.startsWith("azure_"))
        .map((tool) => tool.name),
    ).toEqual([
      "azure_list_skills",
      "azure_read_skill",
      "azure_query_resources",
    ]);
    expect(publisher.skills.map((item) => item.slug)).toEqual([
      "codex-azure-resource-lookup",
    ]);
    expect(
      profiles
        .find((profile) => profile.role === "director")!
        .tools.some((tool) => tool.name.startsWith("azure_")),
    ).toBe(false);
    computerAllowed = false;
    const denied = (
      await runtime.profileAssignments(scope.ownerId, scope.botId)
    ).find((profile) => profile.role === "publicador")!;
    expect(denied.tools.some((tool) => tool.name.startsWith("azure_"))).toBe(
      false,
    );
  } finally {
    if (oldBase === undefined) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = oldBase;
  }
});

test("engine really dispatches twelve role-specific runners, accepted dependencies and independent evaluations", async () => {
  const tasks = motionRoles.map((role, index) =>
    task(role, index ? [motionRoles[index - 1]!] : []),
  );
  let run = newWorkflow(
    scope,
    "motion-dispatch",
    planSchema.parse({ objective: "Synthetic Motion delegation", tasks }),
  );
  let held = false;
  const store: WorkflowStore = {
    create: async () => structuredClone(run),
    get: async () => structuredClone(run),
    update: async (_scope, _id, change) => {
      change(run);
      return structuredClone(run);
    },
    acquire: async () => true,
    release: async () => {},
    renew: async () => true,
    acquireComputer: async () => {
      if (held) return false;
      held = true;
      return true;
    },
    releaseComputer: async () => {
      held = false;
    },
  };
  const order: string[] = [],
    evaluated: string[] = [],
    calls = new Map<string, number>();
  const granted = [
    ...new Set(motionRoles.flatMap((role) => motionProfiles[role].skills)),
  ].map(skill);
  const runner = createAgentRunner({
    ...scope,
    research: async () => ({ text: "unused" }),
    tools: async (current) =>
      createMotionSkillTools(
        current.role as (typeof motionRoles)[number],
        async () => granted,
      ),
    call: async (model, effort, body) => {
      const input = body.input as { content?: string }[];
      const assignment = JSON.parse(input[0]!.content!);
      const role = assignment.objective as (typeof motionRoles)[number];
      expect(model).toBe(agentModels[role].model);
      expect(effort).toBe(agentModels[role].effort);
      expect(String(body.instructions)).toContain(
        "Do not delegate to other agents",
      );
      expect(String(body.instructions)).toContain("motion_list_skills");
      const iteration = (calls.get(role) ?? 0) + 1;
      calls.set(role, iteration);
      if (iteration === 1) {
        order.push(role);
        for (const dependency of assignment.dependencies)
          expect(evaluated).toContain(dependency.id);
        return {
          status: "completed",
          output: [
            {
              type: "function_call",
              call_id: `${role}-skills`,
              name: "motion_list_skills",
              arguments: "{}",
            },
          ],
        };
      }
      return response({
        text: `${role} observed assigned skills`,
        evidence: [`${role}-skills`],
        artifacts: [],
      });
    },
  });
  run = await createWorkflowEngine(store).execute(
    scope,
    run.id,
    runner,
    async (current) => {
      expect(current.checkpoint?.calls[0]?.state).toBe("completed");
      expect(current.checkpoint?.calls[0]?.name).toBe("motion_list_skills");
      evaluated.push(current.role);
      return { accepted: true, feedback: "Observed synthetic inventory" };
    },
  );
  expect(run.status).toBe("completed");
  expect(order).toEqual([...motionRoles]);
  expect(evaluated).toEqual([...motionRoles]);
  expect(run.tasks.every((current) => current.verdict?.accepted)).toBe(true);
});

test("creative inference fails over with the original media receipt and keeps the backup for the next specialist", async () => {
  let run = newWorkflow(scope, "motion-failover", planSchema.parse({
    objective: "Synthetic image and design handoff",
    tasks: [
      { ...task("artista"), requiredTools: ["mcp__higgsfield__generate_image"] },
      task("disenador", ["artista"]),
    ],
  }));
  const store: WorkflowStore = {
    create: async () => structuredClone(run),
    get: async () => structuredClone(run),
    update: async (_scope, _id, change) => {
      change(run);
      return structuredClone(run);
    },
    acquire: async () => true,
    release: async () => {},
    renew: async () => true,
    acquireComputer: async () => true,
    releaseComputer: async () => {},
  };
  const models: string[] = [];
  const jobId = crypto.randomUUID();
  let submissions = 0;
  const call = createOrchestrationCall(async (model, _effort, body) => {
    models.push(model);
    if (JSON.stringify(body.input).includes(jobId))
      throw Object.assign(new Error("Billing disabled"), { statusCode: 402 });
    return { status: "completed", output: [{
      type: "function_call",
      provider: "google",
      call_id: "submitted-image",
      name: "mcp__higgsfield__generate_image",
      arguments: JSON.stringify({ params: { model: "synthetic", prompt: "Blue robot" } }),
    }] };
  }, async (model, _effort, body) => {
    models.push(model);
    const input = JSON.stringify(body.input);
    expect(input).toContain(jobId);
    if (input.includes("Historical tool result"))
      expect(input).toContain("do not repeat completed actions");
    return response({ text: jobId, evidence: [jobId], artifacts: [] });
  }, undefined);
  const runner = createAgentRunner({
    ...scope,
    research: async () => ({ text: "unused" }),
    call,
    tools: async current => current.role === "artista" ? [{
      definition: {
        name: "mcp__higgsfield__generate_image",
        description: "Synthetic media submission",
        parameters: { type: "object" },
      },
      execute: async () => {
        submissions++;
        return JSON.stringify({ job_id: jobId, status: "queued" });
      },
    }] : [],
  });
  const result = await createWorkflowEngine(store).execute(scope, run.id, runner,
    async () => ({ accepted: true, feedback: "Verified synthetic receipt" }));
  expect(result.status).toBe("completed");
  expect(run.motionModelTier).toBe(1);
  expect(submissions).toBe(1);
  expect(models).toEqual([
    agentModels.artista.model, agentModels.artista.model, "gpt-6.2-sol", "gpt-6.2-sol",
  ]);
  expect(result.tasks.map(current => current.checkpoint?.executedModel))
    .toEqual(["gpt-6.2-sol", "gpt-6.2-sol"]);
  expect(result.tasks[0]?.checkpoint?.calls[0]?.result).toContain(jobId);
});

test("Motion Creative mutation suspension preserves the pending action instead of pretending success", async () => {
  let saved: Checkpoint | undefined;
  const runner = createAgentRunner({
    ...scope,
    research: async () => ({ text: "unused" }),
    tools: async () => [
      {
        definition: {
          name: "computer_write_file",
          description: "Synthetic protected write",
          parameters: { type: "object" },
        },
        execute: async () => {
          throw new HeadlessToolSuspension("synthetic approval");
        },
      },
    ],
    call: async () => ({
      status: "completed",
      output: [
        {
          type: "function_call",
          call_id: "pending-write",
          name: "computer_write_file",
          arguments: "{}",
        },
      ],
    }),
  });
  await expect(
    runner({
      task: { ...task("programador"), status: "running", attempt: 1 },
      dependencies: [],
      signal: new AbortController().signal,
      checkpoint: async (state) => {
        saved = state;
      },
    }),
  ).rejects.toBeInstanceOf(WorkflowWaiting);
  expect(saved?.calls[0]?.state).toBe("waiting");
  expect(saved?.final).toBeUndefined();
});
