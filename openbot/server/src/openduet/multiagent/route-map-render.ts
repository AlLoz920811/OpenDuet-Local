import { defaultProvider } from "@aws-sdk/credential-provider-node";
import {
  fitRouteMap, mapPoint, routeMapHeight, routeMapPoint, routeMapWidth,
  type MapPoint, type RouteMapView,
} from "@openbot/shared/route-map";
import type { WorkflowWidget } from "@openbot/shared/workflow-widgets";
import { Hash } from "@smithy/hash-node";
import { SignatureV4 } from "@smithy/signature-v4";
import { resolveBackupRoutePoints } from "../../plugins/route-backups";

type RouteWidget = Extract<WorkflowWidget, { kind: "route" }>;
type MapLocation = { points: MapPoint[]; trace: boolean };
const google = "Google Maps / Google Routes API";

export function googleMapKeyRequired(source: RouteWidget["data"]["source"]) {
  return source === google;
}

async function googlePoint(value: string, key: string, signal: AbortSignal): Promise<MapPoint | undefined> {
  const url = new URL("https://maps.googleapis.com/maps/api/geocode/json");
  const placeId = /^(?:place_id:|places\/)(.+)$/.exec(value)?.[1];
  url.searchParams.set(placeId ? "place_id" : "address", placeId ?? value);
  url.searchParams.set("key", key);
  const response = await fetch(url, { signal, redirect: "error" });
  if (!response.ok) return;
  const { results } = await response.json();
  const point = results?.[0]?.geometry?.location;
  if (point) return mapPoint.safeParse([point.lng, point.lat]).data;
}

export async function locateRouteMap(widget: RouteWidget, key?: string): Promise<MapLocation | undefined> {
  const shape = widget.data.routes[0]?.shape;
  if (shape) return { points: shape, trace: true };
  if (!widget.input) return;
  const { origin, destination } = widget.input;
  const ends = [routeMapPoint(origin), routeMapPoint(destination)];
  if (ends[0] && ends[1]) return { points: [ends[0], ends[1]], trace: false };
  if (widget.data.source === google) {
    if (!key) return;
    const signal = AbortSignal.timeout(8_000);
    const points = await Promise.all([origin, destination].map((value, index) => ends[index] ?? googlePoint(value, key, signal)));
    if (points[0] && points[1]) return { points: [points[0], points[1]], trace: false };
    return;
  }
  const points = await resolveBackupRoutePoints(widget.data.source, widget.input);
  if (points?.[0] && points[1]) return { points, trace: false };
}

const lonLat = ([lon, lat]: MapPoint) => `${lon.toFixed(5)},${lat.toFixed(5)}`;
const latLon = ([lon, lat]: MapPoint) => lonLat([lat, lon]);
const asSpace = (point: MapPoint) => lonLat(point).replace(",", " ");

export async function renderRouteMap(
  widget: RouteWidget,
  location: MapLocation,
  requested?: RouteMapView,
  googleKey?: string,
) {
  const { points, trace } = location;
  const source = widget.data.source;
  const view = requested ?? fitRouteMap(points, source === google ? 256 : 512);
  const coordinates = [points[0]!, points.at(-1)!];
  const center: MapPoint = [view.lon, view.lat];
  const size = { width: String(routeMapWidth), height: String(routeMapHeight), zoom: String(view.zoom) };
  let url: URL;
  let headers: HeadersInit = {};
  if (source === google) {
    if (!googleKey) return;
    url = new URL("https://maps.googleapis.com/maps/api/staticmap");
    url.search = new URLSearchParams({
      center: latLon(center), zoom: size.zoom, size: size.width + "x" + size.height, key: googleKey,
      maptype: "roadmap", language: "es", region: "mx",
    }).toString();
    coordinates.forEach((point, index) => url.searchParams.append("markers", `label:${index ? "B" : "A"}|${latLon(point)}`));
    if (trace) url.searchParams.set("path", "color:0x2563eb|weight:4|" + points.map(latLon).join("|"));
  } else if (source === "Azure Maps") {
    const key = process.env.OPENDUET_AZURE_MAPS_KEY?.trim();
    if (!key) return;
    url = new URL("https://atlas.microsoft.com/map/static");
    url.search = new URLSearchParams({
      "api-version": "2024-04-01", center: lonLat(center), ...size, language: "es-MX",
      pins: "default||" + coordinates.map((point, index) => `'${index ? "B" : "A"}'${asSpace(point)}`).join("|"),
    }).toString();
    if (trace) url.searchParams.set("path", "lc2563eb|lw4||" + points.map(asSpace).join("|"));
    headers = { "subscription-key": key };
  } else {
    const region = process.env.OPENDUET_AWS_LOCATION_REGION?.trim();
    if (!region || !/^[a-z]{2}(?:-[a-z0-9]+)+-\d+$/.test(region)) return;
    url = new URL(`https://maps.geo.${region}.amazonaws.com/v2/static/map`);
    const overlay = coordinates.map((point, index) =>
      `point:${lonLat(point)};label=${index ? "B" : "A"};size=medium;color=#2563eb`,
    );
    if (trace) overlay.unshift("line:" + points.map(lonLat).join(",") + ";width=4;color=#2563eb");
    const query = { center: lonLat(center), ...size, style: "Standard", lang: "es", "compact-overlay": overlay.join("|") };
    url.search = new URLSearchParams(query).toString();
    const profile = process.env.OPENDUET_AWS_LOCATION_PROFILE?.trim() || process.env.OPENDUET_BEDROCK_PROFILE?.trim();
    const signer = new SignatureV4({
      region, service: "geo-maps", credentials: defaultProvider({ profile }), sha256: Hash.bind(null, "sha256"),
    });
    headers = (await signer.sign({
      method: "GET", protocol: url.protocol, hostname: url.hostname, path: url.pathname, query,
      headers: { host: url.host },
    })).headers;
  }

  const options = { headers, signal: AbortSignal.timeout(10_000), redirect: "error" as const };
  const result = await fetch(url, options).catch((error: unknown) => {
    // The image request is read-only. Retry a dropped connection once without a new time allowance.
    if (error instanceof Error && "code" in error && error.code === "ECONNRESET")
      return fetch(url, options);
    throw error;
  });
  const contentType = result.headers.get("Content-Type")?.split(";")[0];
  if (!result.ok || !result.body || (contentType !== "image/png" && contentType !== "image/jpeg")) {
    await result.body?.cancel();
    return;
  }
  return new Response(result.body, {
    headers: {
      "Content-Type": contentType,
      "Cache-Control": "private, no-store",
      "X-OpenDuet-Map-View": JSON.stringify(view),
      "X-OpenDuet-Map-Trace": trace ? "1" : "0",
    },
  });
}
