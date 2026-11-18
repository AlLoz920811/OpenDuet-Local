import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import {
  type AzureCli,
  AzureQueryError,
  assignedAzureSkills,
  azureCliFailure,
  azureScope,
  costPeriod,
  createAzureTools,
  normalizeCosts,
  validateCostNextLink,
} from "../src/openduet/multiagent/azure";
import {
  agentModels,
  type Checkpoint,
  computerRoles,
  type TaskState,
} from "../src/openduet/multiagent/contracts";
import {
  createAgentRunner,
  roleAllowsTool,
} from "../src/openduet/multiagent/runners";
import { workflowToolOutput } from "../src/openduet/multiagent/tool-output";

const subscription = "11111111-1111-4111-8111-111111111111";
const otherSubscription = "22222222-2222-4222-8222-222222222222";
const env = {
  OPENDUET_AZURE_OWNER_ID: "owner",
  OPENDUET_AZURE_SUBSCRIPTIONS: subscription,
};
const skill = {
  slug: "codex-azure-cost",
  title: "azure-cost",
  summary: "Costs",
  instructions: "Read actual costs; credentials are never part of the report.",
};
const context = () => ({
  toolCallId: "synthetic-azure",
  signal: new AbortController().signal,
});
const columns = [
  { name: "Cost" },
  { name: "ServiceName" },
  { name: "Currency" },
];
const account = {
  id: subscription,
  name: "Synthetic account",
  state: "Enabled",
};
const resource = {
  id: `/subscriptions/${subscription}/resources/a`,
  name: "synthetic",
  type: "test/resource",
  resourceGroup: "test",
  location: "test",
};
function fixtures(cli: AzureCli, ownerId = "owner") {
  return createAzureTools({ ownerId, env, cli, skills: async () => [skill] });
}
async function invoke(
  tools: ReturnType<typeof fixtures>,
  name: string,
  args: object,
) {
  const tool = tools.find((item) => item.definition.name === name);
  if (!tool) throw new Error("Missing test tool");
  return await tool.execute(args, context());
}
test("Azure owner, subscription and argument validation reject access before invoking the CLI", async () => {
  let calls = 0;
  const cli: AzureCli = async () => {
    calls++;
    return account;
  };
  await expect(
    invoke(fixtures(cli, "stranger"), "azure_query_resources", {}),
  ).rejects.toThrow("owner");
  await expect(
    invoke(fixtures(cli), "azure_query_resources", {
      subscriptionId: otherSubscription,
    }),
  ).rejects.toThrow("authorized");
  await expect(
    invoke(fixtures(cli), "azure_query_resources", {
      command: "az group delete",
    }),
  ).rejects.toThrow();
  expect(calls).toBe(0);
  expect(() => azureScope("owner", subscription, {})).toThrow();
});
test("Azure skills are narrowed to current grants and revoked skills cannot be read", async () => {
  let skills = [skill, { ...skill, slug: "foreign", title: "mail" }];
  const tools = createAzureTools({
    ownerId: "owner",
    env,
    skills: async () => skills,
  });
  expect(assignedAzureSkills(skills)).toEqual([skill]);
  expect(
    await invoke(tools, "azure_read_skill", { slug: skill.slug }),
  ).toHaveProperty("instructions", skill.instructions);
  skills = [];
  await expect(
    invoke(tools, "azure_read_skill", { slug: skill.slug }),
  ).rejects.toThrow("granted");
  const full = JSON.stringify({ ...skill, instructions: "x".repeat(30000) });
  expect(workflowToolOutput("azure_read_skill", full)).toBe(full);
});
test("inventory follows all scoped Resource Graph pages and rejects incomplete totals", async () => {
  let page = 0;
  const cli: AzureCli = async (args) => {
    if (args[0] === "account") return account;
    const body = JSON.parse(
      await readFile(args[args.indexOf("--body") + 1]!.slice(1), "utf8"),
    );
    expect(body.subscriptions).toEqual([subscription]);
    if (page++ === 0)
      return { data: [resource], totalRecords: 2, $skipToken: "next" };
    expect(body.options.$skipToken).toBe("next");
    return {
      data: [{ ...resource, id: `${resource.id}b`, name: "second" }],
      totalRecords: 2,
    };
  };
  expect(
    await invoke(fixtures(cli), "azure_query_resources", {}),
  ).toMatchObject({
    totalRecords: 2,
    inventoryComplete: true,
    byType: { "test/resource": 2 },
  });
  const incomplete: AzureCli = async (args) =>
    args[0] === "account" ? account : { data: [resource], totalRecords: 2 };
  await expect(
    invoke(fixtures(incomplete), "azure_query_resources", {}),
  ).rejects.toThrow("incomplete");
});
test("cost pagination preserves exact scope, report period and separate currencies", async () => {
  let page = 0;
  const cli: AzureCli = async (args) => {
    if (args[0] === "account") return account;
    const body = JSON.parse(
      await readFile(args[args.indexOf("--body") + 1]!.slice(1), "utf8"),
    );
    expect(body.type).toBe("ActualCost");
    expect(body.timeframe).toBe("Custom");
    expect(body.timePeriod.from).toMatch(/Z$/);
    expect(body.dataset.grouping[0].name).toBe("ServiceName");
    return {
      properties: {
        columns,
        rows:
          page++ === 0
            ? [[1.25, "A", "USD"]]
            : [
                [2.5, "B", "USD"],
                [9, "C", "MXN"],
              ],
        nextLink:
          page === 1
            ? `https://management.azure.com/subscriptions/${subscription}/providers/Microsoft.CostManagement/query?api-version=2023-11-01&$skiptoken=test`
            : null,
      },
    };
  };
  expect(
    await invoke(fixtures(cli), "azure_query_costs", {
      timeframe: "MonthToDate",
      groupBy: "ServiceName",
    }),
  ).toMatchObject({ totalsByCurrency: { USD: 3.75, MXN: 9 }, complete: true });
  expect(() =>
    validateCostNextLink(
      `https://evil.test/subscriptions/${subscription}/providers/Microsoft.CostManagement/query`,
      subscription,
    ),
  ).toThrow();
  expect(() =>
    validateCostNextLink(
      `https://management.azure.com/subscriptions/${otherSubscription}/providers/Microsoft.CostManagement/query`,
      subscription,
    ),
  ).toThrow();
});
test("invalid cost data never becomes a zero bill and quota errors are not retried", async () => {
  expect(() =>
    normalizeCosts(columns, [[null, "A", "USD"]], "ServiceName"),
  ).toThrow();
  let queries = 0;
  const cli: AzureCli = async (args) => {
    if (args[0] === "account") return account;
    queries++;
    throw new AzureQueryError("rate_limit", 429, 60);
  };
  await expect(
    invoke(fixtures(cli), "azure_query_costs", {
      timeframe: "MonthToDate",
      groupBy: "ServiceName",
    }),
  ).resolves.toMatchObject({
    available: false,
    complete: false,
    error: { code: "rate_limit", status: 429, retryAfterSeconds: 60 },
  });
  expect(queries).toBe(1);
  expect(costPeriod("TheLastMonth", new Date("2026-01-11T10:00:00Z"))).toEqual({
    from: "2025-12-01T00:00:00.000Z",
    to: "2025-12-31T23:59:59.999Z",
    timezone: "UTC",
  });
});

test("Azure diagnostics preserve only safe failure details and the longest provider backoff", async () => {
  const error = azureCliFailure(
    'private token and URL\nOPENDUET_AZURE_HTTP={"status":429,"retryAfterSeconds":90}\nOPENDUET_AZURE_HTTP={"status":429,"retryAfterSeconds":10}\n',
  );
  expect(error).toMatchObject({
    code: "rate_limit",
    status: 429,
    retryAfterSeconds: 90,
  });
  expect(error.message).not.toContain("private");
  expect(azureCliFailure("ConnectionResetError(10054)").code).toBe(
    "connection_failed",
  );
  const tools = fixtures(async () => {
    throw new AzureQueryError("connection_failed");
  });
  expect(await invoke(tools, "azure_query_resources", {})).toMatchObject({
    available: false,
    complete: false,
    error: { code: "connection_failed" },
  });
});

test("a failed read reaches the specialist as evidence and does not suspend the workflow as an uncertain mutation", async () => {
  let calls = 0;
  let checkpoint: Checkpoint | undefined;
  const runner = createAgentRunner({
    ownerId: "owner",
    botId: "synthetic",
    research: async () => ({ text: "unused" }),
    tools: async () =>
      fixtures(async () => {
        throw new AzureQueryError("connection_failed");
      }),
    call: async (_model, _effort, body) => {
      if (calls++ === 0)
        return {
          status: "completed",
          output: [
            {
              type: "function_call",
              name: "azure_query_costs",
              call_id: "failed-read",
              arguments: JSON.stringify({
                timeframe: "MonthToDate",
                groupBy: "ServiceName",
              }),
            },
          ],
        };
      expect(JSON.stringify(body.input)).toContain("connection_failed");
      expect(JSON.stringify(body.input)).toContain("available");
      return {
        status: "completed",
        output: [
          {
            type: "message",
            content: [
              {
                type: "output_text",
                text: JSON.stringify({
                  text: "Cost query unavailable; no amount claimed.",
                  evidence: ["connection_failed"],
                  artifacts: [],
                }),
              },
            ],
          },
        ],
      };
    },
  });
  const result = await runner({
    task: {
      id: "failure",
      role: "azure",
      objective: "Read costs",
      acceptance: ["Report provider error without inventing spend"],
      dependsOn: [],
      attempt: 1,
      status: "running",
    },
    dependencies: [],
    signal: context().signal,
    checkpoint: async (value) => {
      checkpoint = value;
    },
  });
  expect(result.text).toContain("unavailable");
  expect(checkpoint?.calls[0]?.state).toBe("completed");
  expect(checkpoint?.calls[0]?.result).toContain('"complete":false');
  expect(calls).toBe(2);
});
test("Azure runs Sol high, records observed results and never receives browser/mail or recursive delegation", async () => {
  expect(agentModels.azure).toEqual({ model: "gpt-6.1-sol", effort: "high" });
  expect(computerRoles.has("azure")).toBe(true);
  for (const name of [
    "computer_click",
    "send_email",
    "run_multi_agent_workflow",
  ])
    expect(roleAllowsTool("azure", name, true)).toBe(false);
  let modelCalls = 0;
  let executions = 0;
  let checkpoint: Checkpoint | undefined;
  const task: TaskState = {
    id: "azure",
    role: "azure",
    objective: "Synthetic resources and costs",
    acceptance: ["Use observations"],
    dependsOn: [],
    attempt: 1,
    status: "running",
  };
  const runner = createAgentRunner({
    ownerId: "owner",
    botId: "synthetic",
    research: async () => ({ text: "unused" }),
    tools: async () => [
      {
        definition: {
          name: "azure_query_resources",
          description: "Synthetic query",
          parameters: { type: "object", properties: {} },
        },
        execute: async () => {
          executions++;
          return { count: 2 };
        },
      },
    ],
    call: async (model, effort, body) => {
      expect(model).toBe("gpt-6.1-sol");
      expect(effort).toBe("high");
      if (modelCalls++ === 0)
        return {
          status: "completed",
          output: [
            {
              type: "function_call",
              name: "azure_query_resources",
              call_id: "q",
              arguments: "{}",
            },
          ],
        };
      expect(JSON.stringify(body.input)).toContain("count");
      return {
        status: "completed",
        output: [
          {
            type: "message",
            content: [
              {
                type: "output_text",
                text: JSON.stringify({
                  text: "2 resources",
                  evidence: ["count=2"],
                  artifacts: [],
                }),
              },
            ],
          },
        ],
      };
    },
  });
  const result = await runner({
    task,
    dependencies: [],
    signal: context().signal,
    checkpoint: async (value) => {
      checkpoint = value;
    },
  });
  expect(result.text).toBe("2 resources");
  expect(executions).toBe(1);
  expect(checkpoint?.calls[0]?.state).toBe("completed");
});
