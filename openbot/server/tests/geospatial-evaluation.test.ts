import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { EARTH_AREA_CALL } from "@openbot/shared/earth-change-map";
import {
  observedGeospatialMaps,
  type TaskState,
} from "../src/openduet/multiagent/contracts";
import { createEvaluator } from "../src/openduet/multiagent/runners";
import { normalizeAreaResult } from "../src/plugins/earth-area";
import { markUntrusted } from "../src/untrusted-content";

const map = normalizeAreaResult(
  { area: "jardin-zenea", fromYear: 2023, toYear: 2024 },
  "2026-11-11T06:30:00.000Z",
  {
    crs: "EPSG:32614",
    resolutionMeters: 10,
    transform: [10, 0, 336160, 0, 10, 2129920],
  },
  JSON.parse(
    readFileSync(
      `${import.meta.dir}/fixtures/alphaearth-zenea-2023-2024.json`,
      "utf8",
    ),
  ).result,
);
const result = markUntrusted(JSON.stringify(map), "Google Earth Engine");
const task: TaskState = {
  id: "earth",
  role: "geospatial",
  objective: "Comparar todo Jardín Zenea de 2023 a 2024",
  acceptance: ["Entregar el mapa observado y su similitud media ponderada"],
  dependsOn: [],
  status: "reviewing",
  attempt: 1,
  checkpoint: {
    input: [],
    steps: 2,
    calls: [
      {
        id: "observed-area",
        name: EARTH_AREA_CALL,
        args: { area: "jardin-zenea", fromYear: 2023, toYear: 2024 },
        state: "completed",
        result,
      },
    ],
  },
};
const outcome = {
  text: "El mapa de 69 celdas tiene similitud media ponderada 0.98110024 y resolución de 10 metros.",
  evidence: ["Google Earth Engine / AlphaEarth Foundations, 2023–2024"],
  artifacts: [],
};
const acceptedResponse = {
  status: "completed",
  output: [
    {
      type: "message",
      content: [
        {
          type: "output_text",
          text: '{"accepted":true,"feedback":"Synthetic evaluator response"}',
        },
      ],
    },
  ],
};

test("evaluator receives the complete observed area map and runtime retention evidence without truncated or duplicated cells", async () => {
  expect(result.length).toBeGreaterThan(6000);
  const evaluate = createEvaluator(
    async (_model, _effort, body) => {
      const input = JSON.parse(String(body.input));
      expect(input.geospatialMapArtifacts).toEqual(
        observedGeospatialMaps(task),
      );
      expect(input.geospatialMapArtifacts[0].map).toEqual(map);
      expect(input.geospatialMapArtifacts[0].map.cells).toHaveLength(69);
      expect(
        input.geospatialMapArtifacts[0].map.statistics.meanSimilarity,
      ).toBeCloseTo(0.98110024, 8);
      expect(input.geospatialMapArtifacts[0].map.geographicBoundary).toEqual(
        map.geographicBoundary,
      );
      expect(input.geospatialMapArtifacts[0].map.grid).toEqual(map.grid);
      expect(JSON.parse(input.observedToolResults[0].result)).toEqual({
        observedMapArtifact: {
          toolCallId: "observed-area",
          field: "geospatialMapArtifacts",
          returnedField: "task.geospatialMaps",
        },
      });
      expect(String(body.input)).not.toContain("Output truncated");
      expect(String(body.input).match(/"cells"/g)).toHaveLength(1);
      expect(body.instructions).toContain(
        "not that a browser rendering test occurred",
      );
      return acceptedResponse;
    },
    "synthetic-owner",
    "synthetic-bot",
  );
  expect(
    (await evaluate(task, outcome, new AbortController().signal)).accepted,
  ).toBe(true);
});

test("malformed or unfinished maps remain unverified and unrelated large tool results keep their existing context limit", async () => {
  for (const change of [
    { result: `${result}\n[Output truncated]` },
    { state: "uncertain" as const },
    { name: "model_invented_map" },
  ]) {
    const invalid = structuredClone(task);
    Object.assign(invalid.checkpoint!.calls[0]!, change);
    invalid.checkpoint!.calls.push({
      id: "other",
      name: "other_tool",
      args: {},
      state: "completed",
      result: "x".repeat(7000),
    });
    const evaluate = createEvaluator(
      async (_model, _effort, body) => {
        const input = JSON.parse(String(body.input));
        expect(input.geospatialMapArtifacts).toBeUndefined();
        expect(input.observedToolResults[1].result).toContain(
          "Output truncated to the workflow context budget.",
        );
        expect(input.observedToolResults[1].result.length).toBeLessThan(6100);
        return acceptedResponse;
      },
      "synthetic-owner",
      "synthetic-bot",
    );
    await evaluate(
      invalid,
      { ...outcome, text: JSON.stringify(map) },
      new AbortController().signal,
    );
  }
});

test("evaluator can distinguish a reused observation from a new external call", async () => {
  const reused = structuredClone(task);
  reused.checkpoint!.calls[0]!.reusedFromCallId = "original-area-call";
  const evaluate = createEvaluator(
    async (_model, _effort, body) => {
      const input = JSON.parse(String(body.input));
      expect(input.observedToolResults[0].reusedFromCallId).toBe(
        "original-area-call",
      );
      expect(input.geospatialMapArtifacts[0].map).toEqual(map);
      return acceptedResponse;
    },
    "synthetic-owner",
    "synthetic-bot",
  );
  await evaluate(reused, outcome, new AbortController().signal);
});
