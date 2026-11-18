import { z } from "zod";

export const EARTH_AREA_TOOL = "compare_alphaearth_area";
export const EARTH_AREA_CALL = `mcp__google-earth-engine__${EARTH_AREA_TOOL}`;
export const earthAreaInput = z
  .strictObject({
    area: z.literal("jardin-zenea").default("jardin-zenea"),
    fromYear: z.number().int().min(2017).max(2024),
    toYear: z.number().int().min(2017).max(2024),
  })
  .refine((input) => input.fromYear < input.toYear);
export type EarthAreaInput = z.infer<typeof earthAreaInput>;
const xy = z.tuple([z.number().finite(), z.number().finite()]);
export type XY = [number, number];
export const earthChangeMapSchema = z.object({
  kind: z.literal("alphaearth-area-map-v1"),
  name: z.literal("Jardín Zenea"),
  fromYear: z.number().int().min(2017).max(2024),
  toYear: z.number().int().min(2017).max(2024),
  queriedAt: z.iso.datetime(),
  source: z.literal("Google Earth Engine / AlphaEarth Foundations"),
  interpretation: z.string().max(400).optional(),
  boundarySource: z.literal("https://www.openstreetmap.org/relation/3236577"),
  boundary: z.array(xy).min(4).max(100),
  geographicBoundary: z.array(xy).min(4).max(100),
  grid: z.object({
    crs: z.literal("EPSG:32614"),
    transform: z.tuple([
      z.number(),
      z.number(),
      z.number(),
      z.number(),
      z.number(),
      z.number(),
    ]),
    resolutionMeters: z.literal(10),
  }),
  cells: z
    .array(
      z.object({
        x: z.number().int(),
        y: z.number().int(),
        similarity: z.number().min(-1).max(1).nullable(),
        center: xy.nullable(),
        areaM2: z.number().positive().max(100.01),
      }),
    )
    .min(1)
    .max(512),
  statistics: z.object({
    areaM2: z.number().positive(),
    validAreaM2: z.number().nonnegative(),
    validCells: z.number().int().nonnegative(),
    missingCells: z.number().int().nonnegative(),
    meanSimilarity: z.number().min(-1).max(1).nullable(),
    minSimilarity: z.number().min(-1).max(1).nullable(),
    maxSimilarity: z.number().min(-1).max(1).nullable(),
  }),
});
export type EarthChangeMap = z.infer<typeof earthChangeMapSchema>;

export function cellRing(
  grid: EarthChangeMap["grid"],
  x: number,
  y: number,
): XY[] {
  const [a, b, c, d, e, f] = grid.transform;
  return [
    [x, y],
    [x + 1, y],
    [x + 1, y + 1],
    [x, y + 1],
    [x, y],
  ].map(([u, v]) => [a * u! + b * v! + c, d * u! + e * v! + f]);
}

export function polygonArea(points: readonly XY[]): number {
  if (points.length < 3) return 0;
  // Translate before summing to avoid cancellation with large UTM coordinates.
  const [ox, oy] = points[0]!;
  return (
    Math.abs(
      points.reduce((sum, [x, y], index) => {
        const [nx, ny] = points[(index + 1) % points.length]!;
        return sum + (x - ox) * (ny - oy) - (nx - ox) * (y - oy);
      }, 0),
    ) / 2
  );
}

/** Clip a simple park outline against an axis-aligned native raster cell. */
export function clipCell(boundary: readonly XY[], ring: readonly XY[]): XY[] {
  const minX = Math.min(...ring.map((p) => p[0])),
    maxX = Math.max(...ring.map((p) => p[0]));
  const minY = Math.min(...ring.map((p) => p[1])),
    maxY = Math.max(...ring.map((p) => p[1]));
  let output = boundary.slice(0, -1);
  for (const [axis, edge, greater] of [
    [0, minX, true],
    [0, maxX, false],
    [1, minY, true],
    [1, maxY, false],
  ] as const) {
    const input = output;
    output = [];
    if (!input.length) break;
    const inside = (p: XY) => (greater ? p[axis] >= edge : p[axis] <= edge);
    for (let i = 0; i < input.length; i++) {
      const p = input[i]!,
        q = input[(i + 1) % input.length]!;
      const pi = inside(p),
        qi = inside(q);
      const intersect = (): XY => {
        const t = (edge - p[axis]) / (q[axis] - p[axis]);
        return [p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])];
      };
      if (pi && qi) output.push(q);
      else if (pi && !qi) output.push(intersect());
      else if (!pi && qi) output.push(intersect(), q);
    }
  }
  return output.length ? [...output, output[0]!] : [];
}

export function earthMapGeoJson(map: EarthChangeMap) {
  return {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: { name: map.name, source: map.boundarySource },
        geometry: { type: "Polygon", coordinates: [map.geographicBoundary] },
      },
      ...map.cells.map((cell) => ({
        type: "Feature",
        properties: {
          x: cell.x,
          y: cell.y,
          fromYear: map.fromYear,
          toYear: map.toYear,
          cosineSimilarity: cell.similarity,
          cosineDistance: cell.similarity === null ? null : 1 - cell.similarity,
          intersectedAreaM2: cell.areaM2,
          resolutionMeters: 10,
          geometryRepresents: "pixel center",
        },
        geometry: cell.center
          ? { type: "Point", coordinates: cell.center }
          : null,
      })),
    ],
  };
}
