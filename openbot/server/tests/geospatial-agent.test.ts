import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  agentModels,
  type Checkpoint,
  computerRoles,
  planSchema,
  publicWorkflow,
  type TaskState,
  type Workflow,
} from "../src/openduet/multiagent/contracts";
import type { ModelCall } from "../src/openduet/multiagent/models";
import { createOrchestrationCall } from "../src/openduet/multiagent/orchestration-call";
import {
  createAgentRunner,
  geospatialToolRefs,
  roleAllowsTool,
} from "../src/openduet/multiagent/runners";
import { workflowToolOutput } from "../src/openduet/multiagent/tool-output";
import { normalizeAreaResult } from "../src/plugins/earth-area";
import { toolNameFor } from "../src/plugins/store";
import { markUntrusted } from "../src/untrusted-content";

const expectedRefs = [
  "google-routes/compute_route_with_traffic",
  "google-maps/search_places",
  "google-maps/search_along_route",
  "google-maps/lookup_weather",
  "google-maps/resolve_names",
  "google-maps/resolve_maps_urls",
  "google-earth-engine/sample_alphaearth",
  "google-earth-engine/compare_alphaearth",
  "google-earth-engine/compare_alphaearth_area",
];
const task: TaskState = {
  id: "route",
  role: "geospatial",
  objective: "Consultar una ruta de Querétaro al aeropuerto con tráfico actual",
  acceptance: ["Presentar la duración devuelta por la herramienta"],
  dependsOn: [],
  status: "running",
  attempt: 1,
};

test("geospatial plans use the requested model without taking a computer lease", () => {
  const { status: _status, attempt: _attempt, ...planned } = task;
  expect(
    planSchema.parse({ objective: task.objective, tasks: [planned] }).tasks[0]
      ?.role,
  ).toBe("geospatial");
  expect(agentModels.geospatial.model).toBe("gemini-3.8-flash");
  expect(computerRoles.has("geospatial")).toBe(false);
});

test("geospatial grants include exactly nine read-only tools and reject spoofed identities", () => {
  expect([...geospatialToolRefs].sort()).toEqual([...expectedRefs].sort());
  for (const ref of expectedRefs) {
    const name = toolNameFor(ref);
    expect(roleAllowsTool("geospatial", name, true, ref)).toBe(true);
    expect(roleAllowsTool("geospatial", name, false, ref)).toBe(false);
    expect(roleAllowsTool("geospatial", name, true)).toBe(false);
    expect(roleAllowsTool("geospatial", `${name}_write`, true, ref)).toBe(
      false,
    );
    expect(roleAllowsTool("geospatial", name, true, `foreign/${ref}`)).toBe(
      false,
    );
  }
  for (const name of [
    "computer_run_command",
    "run_multi_agent_workflow",
    "mcp__google-maps__delete_place",
    "mcp__google-earth-engine__export_unapproved_asset",
  ]) {
    expect(roleAllowsTool("geospatial", name, true, expectedRefs[0])).toBe(
      false,
    );
  }
});

test("geospatial runner records actual tool evidence and resumes without replaying a completed call", async () => {
  const routeName = toolNameFor(expectedRefs[0]!);
  let calls = 0;
  let executed = 0;
  let saved: Checkpoint | undefined;
  const outcome = {
    text: "La duración sintética observada es 30 minutos.",
    evidence: ["synthetic-fixture: durationSeconds=1800"],
    artifacts: [],
  };
  const call: ModelCall = async (model, _effort, body) => {
    expect(model).toBe("gemini-3.8-flash");
    expect((body.tools as { name: string }[]).map((tool) => tool.name)).toEqual(
      [routeName, "read_observation"],
    );
    const parameters = (
      body.tools as { parameters: Record<string, unknown> }[]
    )[0]!.parameters;
    expect(parameters).toEqual({
      type: "object",
      properties: {
        origin: { type: "string" },
        optional: { type: "boolean" },
        options: {
          type: "object",
          properties: { avoidTolls: { type: "boolean" } },
        },
      },
      required: ["origin"],
      additionalProperties: false,
    });
    calls++;
    if (calls === 1)
      return {
        status: "completed",
        output: [
          {
            type: "function_call",
            call_id: "synthetic-route",
            name: routeName,
            arguments: JSON.stringify({ origin: "Querétaro", optional: null }),
          },
        ],
      };
    expect(JSON.stringify(body.input)).toContain("durationSeconds");
    return {
      status: "completed",
      output: [
        {
          type: "message",
          content: [{ type: "output_text", text: JSON.stringify(outcome) }],
        },
      ],
    };
  };
  const runner = createAgentRunner({
    ownerId: "synthetic-owner",
    botId: "synthetic-bot",
    call,
    research: async () => {
      throw new Error("Geospatial work must not route to public research");
    },
    tools: async () => [
      {
        definition: {
          name: routeName,
          description: "Synthetic route fixture",
          parameters: {
            $schema: "https://json-schema.org/draft/2020-12/schema",
            type: "object",
            properties: {
              origin: { type: "string" },
              optional: { type: "boolean" },
              options: {
                type: "object",
                properties: { avoidTolls: { type: "boolean" } },
              },
            },
            required: ["origin"],
            additionalProperties: false,
          },
        },
        execute: async (args) => {
          expect(args).toEqual({ origin: "Querétaro" });
          executed++;
          return JSON.stringify({ durationSeconds: 1800 });
        },
      },
    ],
  });
  const invoke = (checkpoint?: Checkpoint) =>
    runner({
      task: { ...task, checkpoint },
      dependencies: [],
      signal: new AbortController().signal,
      checkpoint: async (state) => {
        saved = structuredClone(state);
      },
    });
  expect(await invoke()).toEqual(outcome);
  expect(saved?.calls[0]?.state).toBe("completed");
  expect(saved?.calls[0]?.result).toContain("1800");
  expect(await invoke(saved)).toEqual(outcome);
  expect(calls).toBe(2);
  expect(executed).toBe(1);
});

test("the geospatial runner changes to Azure after a provider failure and preserves tool receipts", async () => {
  const routeName = toolNameFor(expectedRefs[0]!);
  const attempts: string[] = [];
  let toolRuns = 0;
  let saved: Checkpoint | undefined;
  const outcome = { text: "30 minutos.", evidence: ["durationSeconds=1800"], artifacts: [] };
  const call = createOrchestrationCall(async model => {
    attempts.push(model);
    throw Object.assign(new Error("Provider payment required"), { status: 402 });
  }, async (model, _effort, body) => {
    attempts.push(model);
    if (attempts.length === 2)
      return { status: "completed", output: [
        { type: "function_call", call_id: "geo-route", name: routeName, arguments: '{"origin":"Querétaro"}' },
      ] };
    expect(JSON.stringify(body.input)).toContain("durationSeconds");
    return { status: "completed", output: [
      { type: "message", content: [{ type: "output_text", text: JSON.stringify(outcome) }] },
    ] };
  }, undefined);
  const runner = createAgentRunner({
    ownerId: "synthetic-owner", botId: "synthetic-bot", call,
    research: async () => ({ text: "Unused" }),
    tools: async () => [{
      definition: { name: routeName, description: "Fixture", parameters: { type: "object" } },
      execute: async () => {
        toolRuns++;
        return '{"durationSeconds":1800}';
      },
    }],
  });
  expect(await runner({
    task: { ...task, checkpoint: {
      input: [], calls: [], steps: 0, model: { model: "gemini-4-hydrogen", effort: "low" },
    } },
    dependencies: [], signal: new AbortController().signal,
    checkpoint: async state => { saved = structuredClone(state); },
  })).toEqual(outcome);
  expect(attempts).toEqual(["gemini-4-hydrogen", "gpt-6.2-sol", "gpt-6.2-sol"]);
  expect(toolRuns).toBe(1);
  expect(saved?.executedModel).toBe("gpt-6.2-sol");
  expect(saved?.calls[0]?.result).toContain("1800");
});

test("a model cannot invoke a geospatial tool missing from its current grant catalog", async () => {
  const runner = createAgentRunner({
    ownerId: "synthetic-owner",
    botId: "synthetic-bot",
    call: async () => ({
      status: "completed",
      output: [
        {
          type: "function_call",
          call_id: "synthetic-revoked",
          name: toolNameFor(expectedRefs[0]!),
          arguments: "{}",
        },
      ],
    }),
    research: async () => ({ text: "Unused public research" }),
    tools: async () => [],
  });
  await expect(
    runner({
      task,
      dependencies: [],
      signal: new AbortController().signal,
      checkpoint: async () => {},
    }),
  ).rejects.toThrow();
});

const syntheticMap = {
  kind: "alphaearth-area-map-v1",
  name: "Jardín Zenea",
  fromYear: 2023,
  toYear: 2024,
  queriedAt: "2026-11-11T06:30:00.000Z",
  source: "Google Earth Engine / AlphaEarth Foundations",
  boundarySource: "https://www.openstreetmap.org/relation/3236577",
  boundary: [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
    [0, 0],
  ],
  geographicBoundary: [
    [-100.393, 20.592],
    [-100.392, 20.592],
    [-100.392, 20.593],
    [-100.393, 20.592],
  ],
  grid: {
    crs: "EPSG:32614",
    resolutionMeters: 10,
    transform: [10, 0, 0, 0, 10, 0],
  },
  cells: [
    { x: 0, y: 0, similarity: 0.9, center: [-100.3925, 20.5925], areaM2: 100 },
  ],
  statistics: {
    areaM2: 100,
    validAreaM2: 100,
    validCells: 1,
    missingCells: 0,
    meanSimilarity: 0.9,
    minSimilarity: 0.9,
    maxSimilarity: 0.9,
  },
};
function mapWorkflow(calls: Checkpoint["calls"]): Workflow {
  return {
    id: "synthetic-workflow",
    ownerId: "owner",
    botId: "bot",
    threadId: "thread",
    sourceRunId: "run",
    objective: "Synthetic map fixture",
    status: "completed",
    createdAt: "2026-11-11T06:30:00.000Z",
    updatedAt: "2026-11-11T06:30:00.000Z",
    events: [],
    tasks: [{ ...task, checkpoint: { calls, input: [], steps: 1 } }],
  };
}
test("delegated results preserve exact validated area observations without exposing checkpoints", () => {
  const call = {
    id: "observed-area",
    name: toolNameFor(expectedRefs[8]!),
    args: {},
    state: "completed" as const,
    result: markUntrusted(JSON.stringify(syntheticMap), "Google Earth Engine"),
  };
  const value = publicWorkflow(mapWorkflow([call])).tasks[0]!;
  expect(value.geospatialMaps).toEqual([
    { toolCallId: call.id, map: syntheticMap },
  ]);
  expect("checkpoint" in value).toBe(false);
  // A returned map can contain only the known schema, never unrelated connector data.
  const extra = {
    ...call,
    result: JSON.stringify({ ...syntheticMap, secret: "private" }),
  };
  expect(JSON.stringify(publicWorkflow(mapWorkflow([extra])))).not.toContain(
    "private",
  );
});
test("failed, wrong-tool, malformed or model-written map data is not promoted to a map artifact", () => {
  const valid = {
    id: "area",
    name: toolNameFor(expectedRefs[8]!),
    args: {},
    state: "completed" as const,
    result: JSON.stringify(syntheticMap),
  };
  for (const changed of [
    { ...valid, state: "uncertain" as const },
    { ...valid, name: "model_generated_map" },
    {
      ...valid,
      result: JSON.stringify({ ...syntheticMap, cells: [{ x: "bad" }] }),
    },
    {
      ...valid,
      result: `${valid.result}\n[Output truncated to the workflow context budget.]`,
    },
  ]) {
    const run = mapWorkflow([changed]);
    run.tasks[0]!.outcome = {
      text: JSON.stringify(syntheticMap),
      evidence: [],
      artifacts: [],
    };
    expect(publicWorkflow(run).tasks[0]!.geospatialMaps).toEqual([]);
  }
  const earlier = { ...valid, id: "earlier" };
  expect(
    publicWorkflow(mapWorkflow([earlier, valid])).tasks[0]!.geospatialMaps,
  ).toHaveLength(1);
  expect(
    publicWorkflow(mapWorkflow([earlier, valid])).tasks[0]!.geospatialMaps?.[0]
      ?.toolCallId,
  ).toBe("area");
});

test("recorded 69-cell Zenea map survives the existing workflow context limit exactly", () => {
  const raw = JSON.parse(
    readFileSync(
      `${import.meta.dir}/fixtures/alphaearth-zenea-2023-2024.json`,
      "utf8",
    ),
  );
  const map = normalizeAreaResult(
    { area: "jardin-zenea", fromYear: 2023, toYear: 2024 },
    "2026-11-11T06:30:00.000Z",
    {
      crs: "EPSG:32614",
      resolutionMeters: 10,
      transform: [10, 0, 336160, 0, 10, 2129920],
    },
    raw.result,
  );
  const name = toolNameFor(expectedRefs[8]!);
  const marked = markUntrusted(JSON.stringify(map), "Google Earth Engine");
  const stored = workflowToolOutput(name, marked);
  expect(stored.length).toBeLessThan(24000);
  expect(stored).toBe(marked);
  const output = publicWorkflow(
    mapWorkflow([
      {
        id: "recorded-area",
        name,
        args: {},
        state: "completed",
        result: stored,
      },
    ]),
  );
  expect(output.tasks[0]!.geospatialMaps?.[0]?.map).toEqual(map);
  expect(output.tasks[0]!.geospatialMaps?.[0]?.map.cells).toHaveLength(69);
});
