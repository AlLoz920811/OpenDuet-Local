import { z } from "zod";
import { compactRouteShape, mapPoint } from "@openbot/shared/route-map";
import { markUntrusted } from "../untrusted-content";
import type { McpCallResult, McpTool } from "./mcp";
import { routeBackup } from "./route-backups";

export const GOOGLE_ROUTES_TOOL = "compute_route_with_traffic";
const ROUTES_URL = "https://routes.googleapis.com/directions/v2:computeRoutes";
const FIELD_MASK =
  "routes.description,routes.routeLabels,routes.distanceMeters,routes.duration,routes.staticDuration,routes.polyline.geoJsonLinestring";

const location = z.string().trim().min(1).max(500);
const routeInput = z.strictObject({
  origin: location.describe(
    "Dirección, latitud,longitud, place_id:ID o places/ID del origen.",
  ),
  destination: location.describe(
    "Dirección, latitud,longitud, place_id:ID o places/ID del destino.",
  ),
  departureTime: z.iso
    .datetime({ offset: true })
    .optional()
    .describe(
      "Salida futura en ISO 8601 con zona horaria. Omitir para salir ahora.",
    ),
  alternatives: z.boolean().optional(),
});

const seconds = z.string().regex(/^\d+(?:\.\d+)?s$/);
const responseSchema = z.object({
  routes: z
    .array(
      z.object({
        description: z.string().max(2_000).optional(),
        routeLabels: z.array(z.string().max(100)).max(5).optional(),
        distanceMeters: z.number().int().nonnegative(),
        duration: seconds,
        staticDuration: seconds,
          polyline: z.object({
            geoJsonLinestring: z.object({ coordinates: z.array(mapPoint) }),
          }).optional().catch(undefined),
      }),
    )
    .max(3)
    .default([]),
});

export const listNeedsCredential = false;

export async function listTools(): Promise<McpTool[]> {
  return [
    {
      name: GOOGLE_ROUTES_TOOL,
      description:
        "Consulta una ruta de automóvil con tráfico actual. Intenta Google Routes y, ante un fallo, Azure Maps y Amazon Location Service cuando estén configurados. Devuelve proveedor, distancia, duración estimada y hora de consulta. Para salir ahora, omite departureTime. Prefiere direcciones completas o coordenadas para permitir el respaldo. Una llamada consulta como máximo una ruta por proveedor. Usa exclusivamente los datos devueltos y evita repetir una consulta fallida.",
      inputSchema: z.toJSONSchema(routeInput),
    },
  ];
}

function failure(text: string): McpCallResult {
  return { text, isError: true, truncated: false };
}

function normalizePlaceReference(value: string) {
  return value.startsWith("places/") ? "place_id:" + value.slice("places/".length) : value;
}

function waypoint(value: string) {
  if (value.startsWith("place_id:")) {
    if (!value.slice(9).trim())
      throw new Error("Falta el identificador del lugar.");
    return { placeId: value.slice(9).trim() };
  }
  const coordinates = /^([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)$/.exec(
    value,
  );
  if (!coordinates) return { address: value };
  const latitude = Number(coordinates[1]);
  const longitude = Number(coordinates[2]);
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180)
    throw new Error("Las coordenadas están fuera de rango.");
  return { location: { latLng: { latitude, longitude } } };
}

export async function callTool(
  connection: { url: string; token?: string },
  toolName: string,
  args: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env,
): Promise<McpCallResult> {
  if (toolName !== GOOGLE_ROUTES_TOOL)
    return failure("Google Routes solo admite consultar rutas con tráfico.");
  if (connection.url !== ROUTES_URL)
    return failure(
      "Configura la credencial de Google Routes en Conexiones de administrador.",
    );
  const parsed = routeInput.safeParse(args);
  if (!parsed.success)
    return failure(
      "Indica origen y destino válidos y una salida ISO 8601 con zona horaria cuando corresponda.",
    );
  const input = {
    ...parsed.data,
    origin: normalizePlaceReference(parsed.data.origin),
    destination: normalizePlaceReference(parsed.data.destination),
  };
  if (input.departureTime && Date.parse(input.departureTime) < Date.now())
    return failure(
      "La hora de salida debe ser futura. Para salir ahora, omite departureTime.",
    );

  let body: Record<string, unknown>;
  try {
    body = {
      origin: waypoint(input.origin),
      destination: waypoint(input.destination),
      travelMode: "DRIVE",
      routingPreference: "TRAFFIC_AWARE_OPTIMAL",
      polylineEncoding: "GEO_JSON_LINESTRING",
      computeAlternativeRoutes: input.alternatives ?? false,
      languageCode: "es-MX",
      units: "METRIC",
      ...(input.departureTime ? { departureTime: input.departureTime } : {}),
    };
  } catch (error) {
    return failure(
      error instanceof Error ? error.message : "La ubicación no es válida.",
    );
  }

  const primary = connection.token
    ? await googleRoutes(connection.token, body, input)
    : failure("Configura la credencial de Google Routes en Conexiones de administrador.");
  return primary.isError ? routeBackup(input, primary, env) : primary;
}

async function googleRoutes(
  token: string,
  body: Record<string, unknown>,
  input: z.infer<typeof routeInput>,
): Promise<McpCallResult> {
  const queriedAt = new Date().toISOString();
  let response: Response;
  try {
    response = await fetch(ROUTES_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": token,
        "X-Goog-FieldMask": FIELD_MASK,
      },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    return failure(
      "Google Routes no respondió. La consulta no se reintentó automáticamente.",
    );
  }
  if (response.status === 429)
    return failure(
      "Google Routes alcanzó un límite de consumo. Revisa la cuota diaria y por minuto del proyecto antes de volver a consultar.",
    );
  if (response.status === 401 || response.status === 403)
    return failure(
      "Google Routes rechazó el acceso. Revisa la clave, su IP autorizada, la API y la facturación del proyecto.",
    );
  if (!response.ok)
    return failure(
      `Google Routes rechazó la consulta (HTTP ${response.status}).`,
    );
  const data = responseSchema.safeParse(
    await response.json().catch(() => null),
  );
  if (!data.success)
    return failure(
      "Google Routes devolvió una respuesta incompleta o no válida.",
    );
  if (!data.data.routes.length)
    return failure(
      "Google Routes no encontró una ruta de automóvil entre esas ubicaciones.",
    );

  const maps = new URL("https://www.google.com/maps/dir/");
  const mapLocation = (value: string) =>
    value.startsWith("place_id:") ? "Lugar seleccionado" : value;
  maps.searchParams.set("api", "1");
  maps.searchParams.set("origin", mapLocation(input.origin));
  maps.searchParams.set("destination", mapLocation(input.destination));
  if (input.origin.startsWith("place_id:"))
    maps.searchParams.set("origin_place_id", input.origin.slice(9));
  if (input.destination.startsWith("place_id:"))
    maps.searchParams.set("destination_place_id", input.destination.slice(9));
  maps.searchParams.set("travelmode", "driving");

  return {
    text: markUntrusted(
      JSON.stringify({
        source: "Google Maps / Google Routes API",
        queriedAt,
        departureTime: input.departureTime ?? queriedAt,
        routingPreference: "TRAFFIC_AWARE_OPTIMAL",
        googleMapsUrl: maps.toString(),
        note: "Duraciones estimadas. La salida actual usa tráfico en vivo; una salida futura combina tráfico histórico y predicción. Google Maps vuelve a calcular el trayecto al abrir el enlace.",
        routes: data.data.routes.map((route) => ({
          description: route.description,
          labels: route.routeLabels ?? [],
          distanceMeters: route.distanceMeters,
          durationSeconds: Number(route.duration.slice(0, -1)),
          staticDurationSeconds: Number(route.staticDuration.slice(0, -1)),
          shape: compactRouteShape(route.polyline?.geoJsonLinestring.coordinates ?? []),
        })),
      }),
      "Google Routes",
    ),
    isError: false,
    truncated: false,
  };
}
