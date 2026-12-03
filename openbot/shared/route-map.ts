import { z } from "zod";

export const trafficRouteCall = "mcp__google-routes__compute_route_with_traffic";
export const mapPoint = z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]);
export type MapPoint = z.infer<typeof mapPoint>;
export const routeShape = z.array(mapPoint).min(2).max(96);

export const routeMapView = z.object({
  lon: z.number().min(-180).max(180),
  lat: z.number().min(-85).max(85),
  zoom: z.number().int().min(1).max(20),
});
export type RouteMapView = z.infer<typeof routeMapView>;
export const routeMapWidth = 640;
export const routeMapHeight = 360;

export function routeMapPoint(value: string): MapPoint | undefined {
  const match = /^([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)$/.exec(value);
  if (match) return mapPoint.safeParse([Number(match[2]), Number(match[1])]).data;
}

export function compactRouteShape(points: MapPoint[]) {
  if (points.length < 2) return;
  const size = Math.min(96, points.length);
  return Array.from({ length: size }, (_, index): MapPoint => {
    const point = points[Math.round(index * (points.length - 1) / (size - 1))]!;
    return [Number(point[0].toFixed(5)), Number(point[1].toFixed(5))];
  });
}

const turns = (value: number) => ((value % 1) + 1) % 1;
function project([lon, lat]: MapPoint): MapPoint {
  const rad = Math.max(-85, Math.min(85, lat)) * Math.PI / 180;
  return [(lon + 180) / 360, (1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2];
}

function unproject([x, y]: MapPoint): MapPoint {
  const lat = Math.atan(Math.sinh((1 - 2 * y) * Math.PI)) * 180 / Math.PI;
  return [turns(x) * 360 - 180, Math.max(-85, Math.min(85, lat))];
}

export function fitRouteMap(points: MapPoint[], tileSize: number): RouteMapView {
  const first = project(points[0]!)[0];
  const positions = points.map(project).map(([x, y]) => [first + turns(x - first + 0.5) - 0.5, y]);
  const xs = positions.map(point => point[0]!);
  const ys = positions.map(point => point[1]!);
  const [minX,maxX] = [Math.min(...xs), Math.max(...xs)];
  const [minY,maxY] = [Math.min(...ys), Math.max(...ys)];
  const [lon, lat] = unproject([(minX + maxX) / 2, (minY + maxY) / 2]);
  const scale = Math.max((maxX - minX) * tileSize / (routeMapWidth - 110), (maxY - minY) * tileSize / (routeMapHeight - 110), 0.00001);
  return { lon, lat, zoom: Math.max(1, Math.min(16, Math.floor(-Math.log2(scale)))) };
}

export function moveRouteMap(view: RouteMapView, dx: number, dy: number, tileSize: number): RouteMapView {
  const [x, y] = project([view.lon, view.lat]);
  const scale = tileSize * 2 ** view.zoom;
  const [lon, lat] = unproject([x - dx / scale, Math.max(0, Math.min(1, y - dy / scale))]);
  return { lon, lat, zoom: view.zoom };
}
