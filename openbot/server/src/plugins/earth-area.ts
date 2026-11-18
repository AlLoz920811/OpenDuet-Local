import {
  type EarthAreaInput,
  type EarthChangeMap,
  type XY,
  cellRing,
  clipCell,
  earthChangeMapSchema,
  polygonArea,
} from "@openbot/shared/earth-change-map";

const BASE = "https://earthengine.googleapis.com/v1";
const COLLECTION = "GOOGLE/SATELLITE_EMBEDDING/V1/ANNUAL";
export class EarthAreaError extends Error {}
// Outer perimeter of OSM relation 3236577, retrieved 2026-11-11.
// Interior gardens are retained: the requested analysis covers the complete park.
export const ZENEA_BOUNDARY: XY[] = [
  [-100.3925058, 20.5932918],
  [-100.392181, 20.5925428],
  [-100.3917019, 20.5927172],
  [-100.3920021, 20.5934778],
  [-100.3924924, 20.5933259],
  [-100.3925058, 20.5932918],
];
const constant = (value: unknown) => ({ constantValue: value });
const ref = (valueReference: string) => ({ valueReference });
const invoke = (functionName: string, args: Record<string, unknown> = {}) => ({
  functionInvocationValue: { functionName, arguments: args },
});
type JsonRequest = (url: string | URL, init?: RequestInit) => Promise<any>;
const rounded = (value: number, decimals = 6) =>
  Number(value.toFixed(decimals));

export async function compareEarthArea(
  input: EarthAreaInput,
  projectId: string,
  queriedAt: string,
  getJson: JsonRequest,
): Promise<EarthChangeMap> {
  const west = Math.min(...ZENEA_BOUNDARY.map((p) => p[0])) - 0.00015;
  const east = Math.max(...ZENEA_BOUNDARY.map((p) => p[0])) + 0.00015;
  const south = Math.min(...ZENEA_BOUNDARY.map((p) => p[1])) - 0.00015;
  const north = Math.max(...ZENEA_BOUNDARY.map((p) => p[1])) + 0.00015;
  const bbox: XY[] = [
    [west, south],
    [east, south],
    [east, north],
    [west, north],
    [west, south],
  ];
  const tiles = [];
  for (const year of [input.fromYear, input.toYear]) {
    const url = new URL(
      `${BASE}/projects/earthengine-public/assets/${COLLECTION}:listAssets`,
    );
    const region = JSON.stringify(
      JSON.stringify({ type: "Polygon", coordinates: [bbox] }),
    );
    url.searchParams.set(
      "filter",
      `start_time >= "${year}-01-01T00:00:00Z" AND start_time < "${year + 1}-01-01T00:00:00Z" AND intersects(${region})`,
    );
    url.searchParams.set("pageSize", "2");
    url.searchParams.set("view", "FULL");
    const listed = await getJson(url);
    if (listed.assets?.length !== 1 || listed.nextPageToken)
      throw new EarthAreaError(
        "No se encontró una única tesela anual que cubra todo el jardín.",
      );
    const tile = listed.assets[0];
    if (
      typeof tile.id !== "string" ||
      !/^GOOGLE\/SATELLITE_EMBEDDING\/V1\/ANNUAL\/[A-Za-z0-9_.-]+$/.test(
        tile.id,
      )
    )
      throw new EarthAreaError("La tesela anual no es válida.");
    tiles.push(tile);
  }
  const nativeGrid = tiles[0].bands?.[0]?.grid;
  const otherGrid = tiles[1].bands?.[0]?.grid;
  const affine = nativeGrid?.affineTransform;
  if (
    nativeGrid?.crsCode !== "EPSG:32614" ||
    affine?.scaleX !== 10 ||
    Math.abs(affine?.scaleY) !== 10 ||
    affine?.shearX ||
    affine?.shearY ||
    !Number.isFinite(affine?.translateX) ||
    !Number.isFinite(affine?.translateY)
  )
    throw new EarthAreaError(
      "La cuadrícula de AlphaEarth no coincide con la proyección esperada para Querétaro.",
    );
  const grid: EarthChangeMap["grid"] = {
    crs: "EPSG:32614",
    resolutionMeters: 10,
    transform: [
      affine.scaleX,
      0,
      affine.translateX,
      0,
      affine.scaleY,
      affine.translateY,
    ],
  };
  if (
    otherGrid?.crsCode !== nativeGrid.crsCode ||
    !["scaleX", "scaleY", "translateX", "translateY", "shearX", "shearY"].every(
      (key) => (otherGrid?.affineTransform?.[key] ?? 0) === (affine[key] ?? 0),
    )
  )
    throw new EarthAreaError(
      "Las cuadrículas anuales no coinciden; no se generó una comparación desplazada.",
    );
  const values: Record<string, unknown> = {
    first: invoke("Image.load", { id: constant(tiles[0].id) }),
    second: invoke("Image.load", { id: constant(tiles[1].id) }),
    projection: invoke("Image.projection", { image: ref("first") }),
    dot: invoke("Image.reduce", {
      image: invoke("Image.multiply", {
        image1: ref("first"),
        image2: ref("second"),
      }),
      reducer: invoke("Reducer.sum"),
    }),
    normFirst: invoke("Image.sqrt", {
      value: invoke("Image.reduce", {
        image: invoke("Image.multiply", {
          image1: ref("first"),
          image2: ref("first"),
        }),
        reducer: invoke("Reducer.sum"),
      }),
    }),
    normSecond: invoke("Image.sqrt", {
      value: invoke("Image.reduce", {
        image: invoke("Image.multiply", {
          image1: ref("second"),
          image2: ref("second"),
        }),
        reducer: invoke("Reducer.sum"),
      }),
    }),
    similarity: invoke("Image.rename", {
      input: invoke("Image.clamp", {
        input: invoke("Image.divide", {
          image1: ref("dot"),
          image2: invoke("Image.multiply", {
            image1: ref("normFirst"),
            image2: ref("normSecond"),
          }),
        }),
        low: constant(-1),
        high: constant(1),
      }),
      names: constant(["similarity"]),
    }),
    polygon: invoke("GeometryConstructors.Polygon", {
      coordinates: constant([ZENEA_BOUNDARY]),
      crs: invoke("Projection", { crs: constant("EPSG:4326") }),
      geodesic: constant(false),
    }),
    bbox: invoke("GeometryConstructors.Polygon", {
      coordinates: constant([bbox]),
      crs: invoke("Projection", { crs: constant("EPSG:4326") }),
      geodesic: constant(false),
    }),
    projected: invoke("Geometry.coordinates", {
      geometry: invoke("Geometry.transform", {
        geometry: ref("polygon"),
        proj: invoke("Projection", { crs: constant("EPSG:32614") }),
        maxError: invoke("ErrorMargin", { value: constant(0.01) }),
        geodesic: constant(false),
      }),
    }),
    samples: invoke("Image.sample", {
      image: invoke("Image.addBands", {
        dstImg: ref("similarity"),
        srcImg: invoke("Image.pixelCoordinates", {
          projection: ref("projection"),
        }),
      }),
      region: ref("bbox"),
      scale: constant(10),
      projection: ref("projection"),
      dropNulls: constant(false),
      geometries: constant(true),
    }),
    result: {
      dictionaryValue: {
        values: {
          boundary: ref("projected"),
          samples: invoke("Collection.toList", {
            collection: ref("samples"),
            count: constant(512),
          }),
        },
      },
    },
  };
  const computed = await getJson(
    `${BASE}/projects/${projectId}/value:compute`,
    {
      method: "POST",
      body: JSON.stringify({ expression: { result: "result", values } }),
    },
  );
  return normalizeAreaResult(input, queriedAt, grid, computed.result);
}

export function normalizeAreaResult(
  input: EarthAreaInput,
  queriedAt: string,
  grid: EarthChangeMap["grid"],
  result: any,
): EarthChangeMap {
  const boundary: XY[] = result?.boundary?.[0];
  if (
    !Array.isArray(boundary) ||
    boundary.length < 4 ||
    boundary.length > 100 ||
    !boundary.every(
      (p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite),
    )
  )
    throw new EarthAreaError(
      "Earth Engine no devolvió el perímetro proyectado.",
    );
  if (
    Math.hypot(
      boundary[0]![0] - boundary.at(-1)![0],
      boundary[0]![1] - boundary.at(-1)![1],
    ) > 1e-6
  )
    throw new EarthAreaError("El perímetro proyectado no está cerrado.");
  const areaM2 = polygonArea(boundary);
  if (areaM2 < 100 || areaM2 > 20000)
    throw new EarthAreaError(
      "El área calculada del jardín está fuera del alcance permitido.",
    );
  const features = Array.isArray(result?.samples)
    ? result.samples
    : result?.samples?.features;
  if (!Array.isArray(features) || features.length > 512)
    throw new EarthAreaError(
      "Earth Engine no devolvió una cuadrícula acotada.",
    );
  const observed = new Map<
    string,
    { similarity: number | null; center: XY | null }
  >();
  for (const feature of features) {
    const { x: centerX, y: centerY, similarity } = feature.properties ?? {};
    // Image.pixelCoordinates reports pixel-center coordinates (e.g. 1870.5).
    // The published affine transform addresses cell corners; retain integer indices.
    const x = Math.round(centerX - 0.5),
      y = Math.round(centerY - 0.5);
    const p = feature.geometry?.coordinates;
    if (
      !Number.isFinite(centerX) ||
      !Number.isFinite(centerY) ||
      Math.abs(centerX - x - 0.5) > 1e-8 ||
      Math.abs(centerY - y - 0.5) > 1e-8 ||
      observed.has(`${x},${y}`)
    )
      throw new EarthAreaError(
        "Earth Engine devolvió índices de celda no válidos o duplicados.",
      );
    if (
      similarity !== undefined &&
      similarity !== null &&
      (!Number.isFinite(similarity) || Math.abs(similarity) > 1.000001)
    )
      throw new EarthAreaError(
        "Earth Engine devolvió una similitud no válida.",
      );
    const center: XY | null =
      feature.geometry?.type === "Point" &&
      Array.isArray(p) &&
      p.length === 2 &&
      p.every(Number.isFinite) &&
      Math.abs(p[0]) <= 180 &&
      Math.abs(p[1]) <= 90
        ? [p[0], p[1]]
        : null;
    observed.set(`${x},${y}`, {
      similarity:
        typeof similarity === "number"
          ? Math.max(-1, Math.min(1, similarity))
          : null,
      center,
    });
  }
  const [a, , c, , e, f] = grid.transform;
  const xs = boundary.map((p) => (p[0] - c) / a),
    ys = boundary.map((p) => (p[1] - f) / e);
  const minX = Math.floor(Math.min(...xs)),
    maxX = Math.floor(Math.max(...xs));
  const minY = Math.floor(Math.min(...ys)),
    maxY = Math.floor(Math.max(...ys));
  if ((maxX - minX + 1) * (maxY - minY + 1) > 512)
    throw new EarthAreaError("La cuadrícula excede el límite del análisis.");
  if (
    ![minX, maxX, minY, maxY].every(
      (v) => Number.isSafeInteger(v) && v >= 0 && v < 16384,
    )
  )
    throw new EarthAreaError(
      "Los índices del jardín quedan fuera de la tesela esperada.",
    );
  const cells: EarthChangeMap["cells"] = [];
  let validAreaM2 = 0,
    weighted = 0;
  const similarities: number[] = [];
  for (let y = minY; y <= maxY; y++)
    for (let x = minX; x <= maxX; x++) {
      const area = polygonArea(clipCell(boundary, cellRing(grid, x, y)));
      if (area < 0.000001) continue;
      const sample = observed.get(`${x},${y}`);
      const similarity = sample?.similarity ?? null;
      cells.push({
        x,
        y,
        similarity: similarity === null ? null : rounded(similarity, 9),
        center: sample?.center ?? null,
        areaM2: rounded(area, 6),
      });
      if (similarity !== null) {
        validAreaM2 += area;
        weighted += similarity * area;
        similarities.push(similarity);
      }
    }
  const total = cells.reduce((sum, cell) => sum + cell.areaM2, 0);
  if (!cells.length || Math.abs(total - areaM2) > 0.01)
    throw new EarthAreaError("La cuadrícula no cubre el perímetro completo.");
  return earthChangeMapSchema.parse({
    kind: "alphaearth-area-map-v1",
    name: "Jardín Zenea",
    ...input,
    queriedAt,
    source: "Google Earth Engine / AlphaEarth Foundations",
    interpretation:
      "Distancia coseno = 1 menos similitud. Son diferencias anuales de características, no porcentajes de terreno cambiado ni causas o riesgos identificados. Los píxeles de los bordes pueden mezclar jardín y calles.",
    boundarySource: "https://www.openstreetmap.org/relation/3236577",
    boundary,
    geographicBoundary: ZENEA_BOUNDARY,
    grid,
    cells,
    statistics: {
      areaM2: rounded(areaM2, 6),
      validAreaM2: rounded(validAreaM2, 6),
      validCells: similarities.length,
      missingCells: cells.length - similarities.length,
      meanSimilarity: validAreaM2 ? rounded(weighted / validAreaM2, 9) : null,
      minSimilarity: similarities.length
        ? rounded(Math.min(...similarities), 9)
        : null,
      maxSimilarity: similarities.length
        ? rounded(Math.max(...similarities), 9)
        : null,
    },
  });
}
