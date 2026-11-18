import type { EarthChangeMap } from "@openbot/shared/earth-change-map";
// Synthetic geometry and observations for isolated interaction tests; never served as real data.
export const earthMapFixture: EarthChangeMap = {
  kind: "alphaearth-area-map-v1",
  name: "Jardín Zenea",
  fromYear: 2023,
  toYear: 2024,
  queriedAt: "2026-11-11T06:30:00.000Z",
  source: "Google Earth Engine / AlphaEarth Foundations",
  boundarySource: "https://www.openstreetmap.org/relation/3236577",
  boundary: [
    [0, 0],
    [15, 0],
    [15, 10],
    [0, 10],
    [0, 0],
  ],
  geographicBoundary: [
    [-100.393, 20.592],
    [-100.392, 20.592],
    [-100.392, 20.593],
    [-100.393, 20.593],
    [-100.393, 20.592],
  ],
  grid: {
    crs: "EPSG:32614",
    resolutionMeters: 10,
    transform: [10, 0, 0, 0, 10, 0],
  },
  cells: [
    { x: 0, y: 0, similarity: 0.9, center: [-100.3925, 20.5925], areaM2: 100 },
    { x: 1, y: 0, similarity: 0.5, center: [-100.3915, 20.5925], areaM2: 50 },
  ],
  statistics: {
    areaM2: 150,
    validAreaM2: 150,
    validCells: 2,
    missingCells: 0,
    meanSimilarity: 0.766666667,
    minSimilarity: 0.5,
    maxSimilarity: 0.9,
  },
};
