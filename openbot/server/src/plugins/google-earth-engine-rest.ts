import { z } from "zod";
import {
  EARTH_AREA_TOOL,
  earthAreaInput,
  type EarthAreaInput,
} from "@openbot/shared/earth-change-map";
import { compareEarthArea, EarthAreaError } from "./earth-area";
import { markUntrusted } from "../untrusted-content";
import type { McpCallResult, McpTool } from "./mcp";

const BASE = "https://earthengine.googleapis.com/v1";
const COLLECTION = "GOOGLE/SATELLITE_EMBEDDING/V1/ANNUAL";
export const EARTH_TOOLS = [
  "sample_alphaearth",
  "compare_alphaearth",
  EARTH_AREA_TOOL,
] as const;
const point = {
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
};
const year = z.number().int().min(2017).max(2024);
const sampleInput = z.strictObject({ ...point, year });
const compareInput = z.strictObject({ ...point, fromYear: year, toYear: year });
const identitySchema = z
  .strictObject({
    projectId: z.string().regex(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/),
    serviceAccount: z.string(),
  })
  .refine(
    (value) =>
      value.serviceAccount ===
      `openduet-earth-reader@${value.projectId}.iam.gserviceaccount.com`,
  );
type EarthIdentity = z.infer<typeof identitySchema>;

export const listNeedsCredential = false;
export async function listTools(): Promise<McpTool[]> {
  return [
    {
      name: EARTH_TOOLS[0],
      description:
        "Obtiene el vector satelital anual de AlphaEarth Foundations en un punto (64 dimensiones, resolución nominal de 10 m, años 2017–2024). No es una imagen en vivo ni una clasificación de suelo. Requiere coordenadas y año. Consulta acotada sin exportaciones ni reintentos automáticos.",
      inputSchema: z.toJSONSchema(sampleInput),
    },
    {
      name: EARTH_TOOLS[1],
      description:
        "Compara los vectores AlphaEarth anuales de un mismo punto entre dos años de 2017–2024. Devuelve similitud coseno como indicador de cambio de las características observadas; no prueba construcciones, deforestación, inundación ni incendios. Para inferir la causa se necesitan datos y validación adicionales.",
      inputSchema: z.toJSONSchema(compareInput),
    },
    {
      name: EARTH_AREA_TOOL,
      description:
        "Genera un mapa de diferencias AlphaEarth de TODO el Jardín Zenea entre dos años de 2017–2024. Analiza todas las celdas nativas de 10 m que intersectan el perímetro exterior verificado. El chat dibuja el mapa automáticamente con celdas seleccionables, cobertura y estadísticas ponderadas por área. Usa esta acción para mapas o análisis de todo el jardín; no la sustituyas por una comparación puntual. No identifica causas ni riesgos. Consume cómputo y no se reintenta automáticamente.",
      inputSchema: z.toJSONSchema(earthAreaInput),
    },
  ];
}

async function accessToken(identity: EarthIdentity): Promise<string> {
  const executable =
    process.env.OPENDUET_GCLOUD_BIN ||
    (process.platform === "win32"
      ? `${process.env.LOCALAPPDATA}/Google/Cloud SDK/google-cloud-sdk/bin/gcloud.cmd`
      : "gcloud");
  const child = Bun.spawn(
    [
      executable,
      "auth",
      "print-access-token",
      "--quiet",
      `--project=${identity.projectId}`,
      `--impersonate-service-account=${identity.serviceAccount}`,
      "--scopes=https://www.googleapis.com/auth/cloud-platform.read-only",
    ],
    { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 15_000 },
  );
  const [code, output] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
  ]);
  if (code !== 0 || output.trim().length < 30)
    throw new Error("Identity unavailable");
  return output.trim();
}

const failure = (text: string): McpCallResult => ({
  text,
  isError: true,
  truncated: false,
});
class EarthApiError extends Error {}
const constant = (value: unknown) => ({ constantValue: value });
const invoke = (functionName: string, args: Record<string, unknown> = {}) => ({
  functionInvocationValue: { functionName, arguments: args },
});

/** Fixed one-point expression: callers cannot submit arbitrary Earth Engine jobs. */
function sampleExpression(asset: string, latitude: number, longitude: number) {
  return invoke("Image.reduceRegion", {
    image: invoke("Image.load", { id: constant(asset) }),
    reducer: invoke("Reducer.first"),
    geometry: invoke("GeometryConstructors.Point", {
      coordinates: constant([longitude, latitude]),
    }),
    scale: constant(10),
    // Earth Engine counts this point's 64 bands against the pixel limit.
    maxPixels: constant(64),
    bestEffort: constant(false),
  });
}

export async function callTool(
  connection: { url: string; token?: string },
  name: string,
  args: Record<string, unknown>,
  authenticate: (identity: EarthIdentity) => Promise<string> = accessToken,
): Promise<McpCallResult> {
  if (connection.url !== BASE || !connection.token)
    return failure(
      "Configura la identidad de lectura de Earth Engine en Conexiones.",
    );
  let identity: EarthIdentity;
  try {
    identity = identitySchema.parse(JSON.parse(connection.token));
  } catch {
    return failure(
      "La configuración de la identidad de Earth Engine no es válida.",
    );
  }
  let latitude = 0;
  let longitude = 0;
  let years: number[] = [];
  let area: EarthAreaInput | undefined;
  if (name === EARTH_AREA_TOOL) {
    const parsed = earthAreaInput.safeParse(args);
    if (!parsed.success)
      return failure(
        "Selecciona Jardín Zenea y dos años de 2017 a 2024, en orden ascendente.",
      );
    area = parsed.data;
  } else if (name === EARTH_TOOLS[0]) {
    const parsed = sampleInput.safeParse(args);
    if (!parsed.success)
      return failure("Indica coordenadas válidas y un año de 2017 a 2024.");
    ({ latitude, longitude } = parsed.data);
    years = [parsed.data.year];
  } else if (name === EARTH_TOOLS[1]) {
    const parsed = compareInput.safeParse(args);
    if (!parsed.success || parsed.data.fromYear >= parsed.data.toYear)
      return failure(
        "Indica coordenadas válidas y dos años de 2017 a 2024, en orden ascendente.",
      );
    ({ latitude, longitude } = parsed.data);
    years = [parsed.data.fromYear, parsed.data.toYear];
  } else return failure("La acción de Earth Engine no está disponible.");

  let token: string;
  try {
    token = await authenticate(identity);
  } catch {
    return failure(
      "No se pudo obtener la identidad de lectura de Earth Engine. Revisa Google Cloud CLI y la suplantación de la cuenta de servicio.",
    );
  }
  const headers = {
    Authorization: `Bearer ${token}`,
    "x-goog-user-project": identity.projectId,
    "Content-Type": "application/json",
  };
  const queriedAt = new Date().toISOString();
  try {
    const getJson = async (url: URL | string, init: RequestInit = {}) => {
      const response = await fetch(url, {
        ...init,
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(25_000),
      });
      if (!response.ok) {
        if (response.status === 429)
          throw new EarthApiError(
            "Earth Engine alcanzó su cuota. No se reintentó la consulta.",
          );
        if (response.status === 401 || response.status === 403)
          throw new EarthApiError(
            "Earth Engine rechazó el acceso. Revisa el registro, la identidad y los permisos del proyecto.",
          );
        throw new EarthApiError(
          `Earth Engine rechazó la consulta (HTTP ${response.status}).`,
        );
      }
      return response.json();
    };
    if (area) {
      const map = await compareEarthArea(
        area,
        identity.projectId,
        queriedAt,
        getJson,
      );
      return {
        text: markUntrusted(JSON.stringify(map), "Google Earth Engine"),
        isError: false,
        truncated: false,
      };
    }
    const samples: Record<string, unknown> = {};
    const assets: string[] = [];
    for (const selectedYear of years) {
      const url = new URL(
        `${BASE}/projects/earthengine-public/assets/${COLLECTION}:listAssets`,
      );
      const region = JSON.stringify(
        JSON.stringify({ type: "Point", coordinates: [longitude, latitude] }),
      );
      url.searchParams.set(
        "filter",
        `start_time >= "${selectedYear}-01-01T00:00:00Z" AND start_time < "${selectedYear + 1}-01-01T00:00:00Z" AND intersects(${region})`,
      );
      url.searchParams.set("pageSize", "2");
      const listed = await getJson(url);
      const asset = listed.assets?.[0]?.id;
      if (
        typeof asset !== "string" ||
        !/^GOOGLE\/SATELLITE_EMBEDDING\/V1\/ANNUAL\/[A-Za-z0-9_.-]+$/.test(
          asset,
        )
      )
        return failure(
          `No se encontró cobertura AlphaEarth para ${selectedYear} en ese punto.`,
        );
      assets.push(asset);
      samples[String(selectedYear)] = sampleExpression(
        asset,
        latitude,
        longitude,
      );
    }
    const computed = await getJson(
      `${BASE}/projects/${identity.projectId}/value:compute`,
      {
        method: "POST",
        body: JSON.stringify({
          expression: {
            result: "samples",
            values: {
              samples: { dictionaryValue: { values: samples } },
            },
          },
        }),
      },
    );
    const vectors = years.map((selectedYear) => {
      const sample = computed.result?.[String(selectedYear)];
      const embedding = Array.from(
        { length: 64 },
        (_, i) => sample?.[`A${String(i).padStart(2, "0")}`],
      );
      if (
        !embedding.every(
          (value) => typeof value === "number" && Number.isFinite(value),
        )
      )
        throw new EarthApiError(
          "Earth Engine devolvió un punto sin las 64 bandas válidas. No se infirió ausencia de cambios.",
        );
      return { year: selectedYear, embedding: embedding as number[] };
    });
    let cosineSimilarity: number | undefined;
    if (vectors.length === 2) {
      const [first, second] = vectors.map((vector) => vector.embedding);
      const dot = first!.reduce(
        (sum, value, i) => sum + value * second![i]!,
        0,
      );
      const norm = Math.hypot(...first!) * Math.hypot(...second!);
      if (norm === 0)
        throw new EarthApiError(
          "AlphaEarth devolvió un vector nulo; no se calculó similitud.",
        );
      cosineSimilarity = Math.max(-1, Math.min(1, dot / norm));
    }
    return {
      text: markUntrusted(
        JSON.stringify({
          source: "Google Earth Engine / AlphaEarth Foundations",
          queriedAt,
          location: { latitude, longitude },
          resolutionMeters: 10,
          datasetUrl:
            "https://developers.google.com/earth-engine/datasets/catalog/GOOGLE_SATELLITE_EMBEDDING_V1_ANNUAL",
          assets,
          vectors,
          ...(cosineSimilarity === undefined ? {} : { cosineSimilarity }),
          note: "Datos anuales, no imágenes ni tráfico en vivo. La similitud describe características de superficie y no identifica por sí sola el tipo o la causa de un cambio, ni cuantifica riesgo de inundación o incendio.",
        }),
        "Google Earth Engine",
      ),
      isError: false,
      truncated: false,
    };
  } catch (error) {
    const message =
      error instanceof EarthApiError || error instanceof EarthAreaError
        ? error.message
        : "Earth Engine no respondió con datos válidos. No se reintentó automáticamente.";
    return failure(message);
  }
}
