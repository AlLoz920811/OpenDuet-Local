import { defaultProvider } from "@aws-sdk/credential-provider-node";
import { Hash } from "@smithy/hash-node";
import { SignatureV4 } from "@smithy/signature-v4";
import { z } from "zod";
import { compactRouteShape, mapPoint, routeMapPoint, type MapPoint } from "@openbot/shared/route-map";
import { markUntrusted } from "../untrusted-content";
import type { McpCallResult } from "./mcp";

type RouteRequest = {
  origin: string;
  destination: string;
  departureTime?: string;
  alternatives?: boolean;
};

type Route = {
  distanceMeters: number;
  durationSeconds: number;
  staticDurationSeconds?: number;
  shape?: MapPoint[];
};

const coordinate = mapPoint;
type Coordinate = z.infer<typeof coordinate>;
const candidate = z.object({ position: coordinate, score: z.number() });
const distance = z.number().finite().nonnegative();
const duration = z.number().int().nonnegative();
const azureSearch = z.object({
  results: z.array(z.object({
    position: z.object({ lat: z.number(), lon: z.number() }),
    score: z.number(),
  })),
});
const azureRoute = z.object({
  distanceInMeters: distance,
  durationTrafficInSeconds: duration,
  durationInSeconds: duration.optional(),
});
const azureFeatures = z.object({ features: z.array(z.object({
  properties: z.unknown(),
  geometry: z.object({
    coordinates: z.union([z.array(mapPoint), z.array(z.array(mapPoint))]),
  }).optional().catch(undefined),
})) });
const azureDirections = azureFeatures.extend({ alternativeRoutes: z.array(azureFeatures).default([]) });
const awsPlaces = z.object({
  ResultItems: z.array(z.object({
    Position: coordinate,
    MatchScores: z.object({ Overall: z.number() }),
  })),
});
const awsDirections = z.object({
  Routes: z.array(z.object({
    Summary: z.object({ Distance: distance, Duration: duration }),
    Legs: z.array(z.object({ Geometry: z.object({ LineString: z.array(mapPoint).optional() }).optional() })).optional().catch(undefined),
  })).min(1).max(3),
});

class RouteBackupError extends Error {}

function unambiguous(matches: Array<z.infer<typeof candidate>>) {
  const [first, second] = z.array(candidate).parse(matches);
  if (!first) throw new RouteBackupError("no encontró la ubicación");
  if (second && second.score >= first.score * 0.95 &&
      Math.hypot(...first.position.map((value, index) => value - second.position[index]!)) > 0.001)
    throw new RouteBackupError("encontró ubicaciones ambiguas; indica coordenadas");
  return first.position;
}

async function waypoints(input: RouteRequest, search: (value: string) => Promise<Coordinate>) {
  const endpoints = [input.origin, input.destination];
  return Promise.all(endpoints.map(value => {
    return routeMapPoint(value) ?? search(value);
  }));
}

async function json(url: URL, options: RequestInit, signal: AbortSignal) {
  const result = await fetch(url, { ...options, signal, redirect: "error" });
  if (!result.ok) {
    await result.body?.cancel();
    throw new RouteBackupError(`rechazó la solicitud (HTTP ${result.status})`);
  }
  return result.json();
}

async function azurePoints(input: RouteRequest, key: string, signal: AbortSignal) {
  return waypoints(input, async value => {
    const url = new URL("/search/fuzzy/json", "https://atlas.microsoft.com");
    url.search = new URLSearchParams({
      "api-version": "1.0", query: value, language: "es-MX", limit: "2", idxSet: "POI,PAD,Addr,Xstr",
      "subscription-key": key,
    }).toString();
    const data = azureSearch.parse(await json(url, {}, signal));
    return unambiguous(data.results.map(match => ({
      position: [match.position.lon, match.position.lat],
      score: match.score,
    })));
  });
}

async function azureMaps(input: RouteRequest, key: string, signal: AbortSignal): Promise<Route[]> {
  const points = await azurePoints(input, key, signal);
  const url = new URL("/route/directions", "https://atlas.microsoft.com");
  url.search = new URLSearchParams({ "api-version": "2025-01-01", "subscription-key": key }).toString();
  const data = azureDirections.parse(await json(url, {
    method: "POST",
    headers: { "content-type": "application/geo+json" },
    body: JSON.stringify({
      type: "FeatureCollection",
      features: points.map((coordinates, pointIndex) => ({
        type: "Feature",
        geometry: { type: "Point", coordinates },
        properties: { pointIndex, pointType: "waypoint" },
      })),
      optimizeRoute: "fastestWithTraffic",
      routeOutputOptions: ["routePath"],
      travelMode: "driving",
      ...(input.departureTime ? { departAt: input.departureTime } : {}),
      maxRouteCount: input.alternatives ? 3 : 1,
    }),
  }, signal));
  const routes = [data, ...data.alternativeRoutes].flatMap(route => route.features.flatMap(feature => {
    const summary = azureRoute.safeParse(feature.properties);
    if (!summary.success) return [];
    return [{
      distanceMeters: summary.data.distanceInMeters,
      durationSeconds: summary.data.durationTrafficInSeconds,
      staticDurationSeconds: summary.data.durationInSeconds,
      shape: compactRouteShape((feature.geometry?.coordinates ?? []).flatMap(coords =>
        typeof coords[0] === "number" ? [coords as MapPoint] : coords as MapPoint[],
      )),
    }];
  }));
  if (!routes.length) throw new RouteBackupError("no devolvió una duración con tráfico");
  return routes.slice(0, input.alternatives ? 3 : 1);
}

function amazonPost(
  region: string,
  profile: string | undefined,
  signal: AbortSignal,
) {
  if (!/^[a-z]{2}(?:-[a-z0-9]+)+-\d+$/.test(region))
    throw new RouteBackupError("tiene una región inválida");
  const credentials = defaultProvider({ profile });
  return async (service: "places" | "routes", path: string, data: object) => {
    const url = new URL(path, `https://${service}.geo.${region}.amazonaws.com`);
    const body = JSON.stringify(data);
    const signed = await new SignatureV4({
      region, service: `geo-${service}`, credentials, sha256: Hash.bind(null, "sha256"),
    }).sign({
      method: "POST", protocol: url.protocol, hostname: url.hostname, path: url.pathname,
      headers: { host: url.host, "content-type": "application/json" }, body,
    });
    signal.throwIfAborted();
    return json(url, { method: "POST", headers: signed.headers, body }, signal);
  };
}

function amazonPoints(input: RouteRequest, post: ReturnType<typeof amazonPost>) {
  return waypoints(input, async value => {
    const data = awsPlaces.parse(await post("places", "/v2/geocode", {
      QueryText: value, Language: "es", MaxResults: 2,
    }));
    return unambiguous(data.ResultItems.map(item => ({
      position: item.Position, score: item.MatchScores.Overall,
    })));
  });
}

async function amazonLocation(
  input: RouteRequest,
  region: string,
  profile: string | undefined,
  signal: AbortSignal,
): Promise<Route[]> {
  const post = amazonPost(region, profile, signal);
  const [origin, destination] = await amazonPoints(input, post);
  const data = awsDirections.parse(await post("routes", "/v2/routes", {
    Origin: origin, Destination: destination, TravelMode: "Car",
    OptimizeRoutingFor: "FastestRoute",
    LegGeometryFormat: "Simple",
    Traffic: { Usage: "UseTrafficData" },
    ...(input.departureTime ? { DepartureTime: input.departureTime } : { DepartNow: true }),
    ...(input.alternatives ? { MaxAlternatives: 2 } : {}),
  }));
  return data.Routes.map(({ Summary, Legs }) => ({
    distanceMeters: Summary.Distance, durationSeconds: Summary.Duration,
    shape: compactRouteShape(Legs?.flatMap(leg => leg.Geometry?.LineString ?? []) ?? []),
  }));
}

export function resolveBackupRoutePoints(
  source: "Azure Maps" | "Amazon Location Service",
  input: RouteRequest,
  env: NodeJS.ProcessEnv = process.env,
) {
  const signal = AbortSignal.timeout(10_000);
  if (source === "Azure Maps" && env.OPENDUET_AZURE_MAPS_KEY?.trim())
    return azurePoints(input, env.OPENDUET_AZURE_MAPS_KEY.trim(), signal);
  if (source === "Amazon Location Service" && env.OPENDUET_AWS_LOCATION_REGION?.trim())
    return amazonPoints(input, amazonPost(
      env.OPENDUET_AWS_LOCATION_REGION.trim(),
      env.OPENDUET_AWS_LOCATION_PROFILE?.trim() || env.OPENDUET_BEDROCK_PROFILE?.trim(),
      signal,
    ));
}

/** Uses only the original locations supplied by the user, with one route request per provider. */
export async function routeBackup(
  input: RouteRequest,
  googleFailure: McpCallResult,
  env: NodeJS.ProcessEnv,
): Promise<McpCallResult> {
  const azureKey = env.OPENDUET_AZURE_MAPS_KEY?.trim();
  const awsRegion = env.OPENDUET_AWS_LOCATION_REGION?.trim();
  if (!azureKey && !awsRegion) return googleFailure;
  if ([input.origin, input.destination].some(value => value.startsWith("place_id:")))
    return {
      ...googleFailure,
      text: googleFailure.text + " Para consultar Azure Maps o Amazon Location, indica direcciones o coordenadas en lugar de un Place ID de Google.",
    };
  const profile = env.OPENDUET_AWS_LOCATION_PROFILE?.trim() || env.OPENDUET_BEDROCK_PROFILE?.trim();
  const providers = [
    { name: "Azure Maps", call: azureKey ? (signal: AbortSignal) => azureMaps(input, azureKey, signal) : undefined },
    { name: "Amazon Location Service", call: awsRegion ? (signal: AbortSignal) => amazonLocation(input, awsRegion, profile, signal) : undefined },
  ];
  const attempts = [{ provider: "Google Routes", status: googleFailure.text }];
  for (const provider of providers) {
    if (!provider.call) {
      attempts.push({ provider: provider.name, status: "sin conexión configurada" });
      continue;
    }
    const queriedAt = new Date().toISOString();
    if (input.departureTime && Date.parse(input.departureTime) < Date.parse(queriedAt))
      return { ...googleFailure, text: googleFailure.text + " La hora de salida ya pasó." };
    try {
      const routes = await provider.call(AbortSignal.timeout(15_000));
      attempts.push({ provider: provider.name, status: "ruta calculada" });
      return {
        text: markUntrusted(JSON.stringify({
          source: provider.name,
          queriedAt,
          departureTime: input.departureTime ?? queriedAt,
          trafficMode: input.departureTime ? "forecast" : "live",
          note: input.departureTime
            ? "Duración estimada para la hora de salida solicitada."
            : "Duración estimada con el tráfico disponible para salir ahora.",
          routes,
          providerAttempts: attempts,
        }), provider.name),
        isError: false,
        truncated: false,
      };
    } catch (error) {
      attempts.push({
        provider: provider.name,
        status: error instanceof RouteBackupError ? error.message : "no pudo calcular la ruta",
      });
    }
  }
  return { ...googleFailure, text: attempts.map(({ provider, status }) => `${provider}: ${status}`).join("\n") };
}
