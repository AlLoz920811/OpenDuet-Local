import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  earthAreaInput,
  polygonArea,
  cellRing,
  clipCell,
} from "@openbot/shared/earth-change-map";
import {
  normalizeAreaResult,
  compareEarthArea,
} from "../src/plugins/earth-area";

const input = { area: "jardin-zenea" as const, fromYear: 2023, toYear: 2024 };
const date = "2026-11-11T06:30:00.000Z";
const grid = {
  crs: "EPSG:32614" as const,
  resolutionMeters: 10 as const,
  transform: [10, 0, 0, 0, 10, 0] as [
    number,
    number,
    number,
    number,
    number,
    number,
  ],
};
const feature = (x: number, y: number, similarity?: number) => ({
  type: "Feature",
  geometry: { type: "Point", coordinates: [-100.39, 20.59] },
  properties: {
    x: x + 0.5,
    y: y + 0.5,
    ...(similarity === undefined ? {} : { similarity }),
  },
});
const rectangle = [
  [0, 0],
  [15, 0],
  [15, 10],
  [0, 10],
  [0, 0],
];

test("area requests accept only the reviewed park and ascending available years", () => {
  expect(earthAreaInput.safeParse(input).success).toBe(true);
  for (const invalid of [
    { ...input, area: "another-city" },
    { ...input, fromYear: 2024, toYear: 2023 },
    { ...input, toYear: 2026 },
    { ...input, polygon: rectangle },
    { ...input, expression: {} },
  ])
    expect(earthAreaInput.safeParse(invalid).success).toBe(false);
});
test("partial boundary cells use clipped area weights and exclude outside pixels", () => {
  const result = normalizeAreaResult(input, date, grid, {
    boundary: [rectangle],
    samples: [feature(0, 0, 0.9), feature(1, 0, 0.5), feature(5, 5, -1)],
  });
  expect(result.cells).toHaveLength(2);
  expect(result.cells.map((c) => c.areaM2)).toEqual([100, 50]);
  expect(result.statistics.areaM2).toBe(150);
  expect(result.statistics.meanSimilarity!).toBeCloseTo(
    (100 * 0.9 + 50 * 0.5) / 150,
    8,
  );
  expect(result.statistics.meanSimilarity).not.toBe(0.7);
});
test("missing samples and masked pixels remain missing and do not enter statistics", () => {
  for (const samples of [
    [feature(0, 0, 0.9), feature(1, 0)],
    [feature(0, 0, 0.9)],
  ]) {
    const result = normalizeAreaResult(input, date, grid, {
      boundary: [rectangle],
      samples,
    });
    expect(result.statistics.validAreaM2).toBe(100);
    expect(result.statistics.missingCells).toBe(1);
    expect(result.statistics.meanSimilarity).toBe(0.9);
    expect(result.cells[1]!.similarity).toBeNull();
  }
  const empty = normalizeAreaResult(input, date, grid, {
    boundary: [rectangle],
    samples: [],
  });
  expect(empty.statistics.meanSimilarity).toBeNull();
  expect(empty.statistics.validAreaM2).toBe(0);
});
test("slanted park boundaries conserve area at the cell edges", () => {
  const triangle: [number, number][] = [
    [0, 0],
    [20, 0],
    [0, 20],
    [0, 0],
  ];
  const areas = [
    cellRing(grid, 0, 0),
    cellRing(grid, 1, 0),
    cellRing(grid, 0, 1),
    cellRing(grid, 1, 1),
  ].map((cell) => polygonArea(clipCell(triangle, cell)));
  expect(areas).toEqual([100, 50, 50, 0]);
  expect(areas.reduce((a, b) => a + b, 0)).toBe(polygonArea(triangle));
});
test("a recorded Google response preserves native half-cell indices and full Zenea coverage", () => {
  const raw = JSON.parse(
    readFileSync(
      `${import.meta.dir}/fixtures/alphaearth-zenea-2023-2024.json`,
      "utf8",
    ),
  );
  const result = normalizeAreaResult(
    input,
    date,
    { ...grid, transform: [10, 0, 336160, 0, 10, 2129920] },
    raw.result,
  );
  expect(result.cells).toHaveLength(69);
  expect(result.statistics.areaM2).toBeCloseTo(5014.176988, 5);
  expect(result.statistics.validAreaM2).toBe(result.statistics.areaM2);
  expect(result.statistics.meanSimilarity).toBeCloseTo(0.98110024, 8);
  const nearest = result.cells
    .filter((c) => c.center)
    .sort(
      (a, b) =>
        Math.hypot(a.center![0] + 100.3921082, a.center![1] - 20.5930315) -
        Math.hypot(b.center![0] + 100.3921082, b.center![1] - 20.5930315),
    )[0]!;
  expect(nearest.similarity!).toBeCloseTo(0.981208475522689, 8);
});
test("oversized, duplicated and malformed provider responses are rejected", () => {
  for (const samples of [
    Array.from({ length: 513 }, () => feature(0, 0, 0.9)),
    [feature(0, 0, 0.9), feature(0, 0, 0.8)],
    [feature(0, 0, 2)],
    [{ properties: { x: 1, y: 1 } }],
  ])
    expect(() =>
      normalizeAreaResult(input, date, grid, {
        boundary: [rectangle],
        samples,
      }),
    ).toThrow();
  expect(() =>
    normalizeAreaResult(input, date, grid, {
      boundary: [
        [
          [0, 0],
          [1000, 0],
          [1000, 1000],
          [0, 1000],
          [0, 0],
        ],
      ],
      samples: [],
    }),
  ).toThrow();
});
test("the area computation uses a fixed full-grid request with no subsampling or exports", async () => {
  const raw = JSON.parse(
    readFileSync(
      `${import.meta.dir}/fixtures/alphaearth-zenea-2023-2024.json`,
      "utf8",
    ),
  );
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  const map = await compareEarthArea(
    input,
    "example-project",
    date,
    async (url, init) => {
      requests.push({ url: String(url), init });
      return String(url).includes(":listAssets")
        ? {
            assets: [
              {
                id: "GOOGLE/SATELLITE_EMBEDDING/V1/ANNUAL/tile",
                bands: [
                  {
                    grid: {
                      crsCode: "EPSG:32614",
                      affineTransform: {
                        scaleX: 10,
                        scaleY: 10,
                        translateX: 336160,
                        translateY: 2129920,
                      },
                    },
                  },
                ],
              },
            ],
          }
        : raw;
    },
  );
  expect(map.cells).toHaveLength(69);
  expect(requests).toHaveLength(3);
  const values = JSON.parse(requests[2]!.init!.body as string).expression
    .values;
  const sample = values.samples.functionInvocationValue;
  expect(sample.functionName).toBe("Image.sample");
  expect(sample.arguments.factor).toBeUndefined();
  expect(sample.arguments.numPixels).toBeUndefined();
  expect(sample.arguments.dropNulls.constantValue).toBe(false);
  expect(
    values.result.dictionaryValue.values.samples.functionInvocationValue
      .functionName,
  ).toBe("Collection.toList");
});
