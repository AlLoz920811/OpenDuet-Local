import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { parametersFor } from "@openbot/toolkit/granted-tool";
import {
  catalogueEntry,
  classifyTool,
  resolveServerUrl,
} from "../src/plugins/catalogue";
import {
  callTool,
  GOOGLE_ROUTES_TOOL,
  listTools,
} from "../src/plugins/google-routes-rest";
import { transportFor } from "../src/plugins/transport";

const connection = {
  url: "https://routes.googleapis.com/directions/v2:computeRoutes",
  token: "test-route-key",
};
const input = {
  origin: "20.5888,-100.3899",
  destination: "Aeropuerto de Querétaro, México",
};
const routes = [
  {
    description: "Ruta de prueba",
    routeLabels: ["DEFAULT_ROUTE"],
    distanceMeters: 32000,
    duration: "2100s",
    staticDuration: "1800s",
  },
];

afterEach(() => mock.restore());

test("the normal plugin registry reaches the Routes adapter and exposes only its read action", async () => {
  const entry = catalogueEntry("google-routes");
  expect(entry?.transport).toBe("google-routes-rest");
  expect(resolveServerUrl("google-routes")?.url).toBe(connection.url);
  expect(transportFor("google-routes-rest").callTool).toBe(callTool);
  expect(classifyTool(entry, GOOGLE_ROUTES_TOOL, true)).toBe("read");
  expect(classifyTool(entry, "unknown", true)).toBe("write");
  const fetchMock = spyOn(globalThis, "fetch");
  expect((await listTools()).map((tool) => tool.name)).toEqual([
    GOOGLE_ROUTES_TOOL,
  ]);
  expect(fetchMock).not.toHaveBeenCalled();
});

test("a current route uses live traffic, one request and a restricted field mask", async () => {
  const fetchMock = spyOn(globalThis, "fetch").mockImplementationOnce(
    async (url, options) => {
      expect(String(url)).toBe(connection.url);
      expect(options?.method).toBe("POST");
      expect(options?.redirect).toBe("error");
      const headers = new Headers(options?.headers);
      expect(headers.get("X-Goog-Api-Key")).toBe(connection.token);
      expect(headers.get("X-Goog-FieldMask")).not.toContain("*");
      const body = JSON.parse(String(options?.body));
      expect(body.routingPreference).toBe("TRAFFIC_AWARE_OPTIMAL");
      expect(body.polylineEncoding).toBe("GEO_JSON_LINESTRING");
      expect(body.travelMode).toBe("DRIVE");
      expect(body.origin).toEqual({
        location: { latLng: { latitude: 20.5888, longitude: -100.3899 } },
      });
      expect(body.destination).toEqual({ address: input.destination });
      expect(body.departureTime).toBeUndefined();
      return Response.json({ routes: routes.map(route => ({
        ...route,
        polyline: { geoJsonLinestring: { type: "LineString", coordinates: [[-100.3899, 20.5888], [-100.188, 20.6226]] } },
      })) });
    },
  );
  const result = await callTool(connection, GOOGLE_ROUTES_TOOL, input);
  expect(result.isError).toBe(false);
  expect(result.text).toContain('source="Google Routes"');
  expect(result.text).toContain('"durationSeconds":2100');
  expect(result.text).toContain('"shape":[[-100.3899,20.5888],[-100.188,20.6226]]');
  expect(result.text).toContain('"staticDurationSeconds":1800');
  expect(result.text).toContain('"queriedAt"');
  expect(result.text).toContain("https://www.google.com/maps/dir/");
  expect(result.text).not.toContain(connection.token);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test("future departure, alternatives and Place IDs survive the complete request", async () => {
  const departureTime = new Date(Date.now() + 3_600_000).toISOString();
  spyOn(globalThis, "fetch").mockImplementationOnce(async (_url, options) => {
    const body = JSON.parse(String(options?.body));
    expect(body.origin).toEqual({ placeId: "place-origin" });
    expect(body.destination).toEqual({ placeId: "place-destination" });
    expect(body.computeAlternativeRoutes).toBe(true);
    expect(body.departureTime).toBe(departureTime);
    return Response.json({ routes });
  });
  const result = await callTool(connection, GOOGLE_ROUTES_TOOL, {
    origin: "place_id:place-origin",
    destination: "places/place-destination",
    alternatives: true,
    departureTime,
  });
  expect(result.isError).toBe(false);
  expect(result.text).toContain("origin_place_id=place-origin");
  expect(result.text).toContain("destination_place_id=place-destination");
  expect(result.text).toContain(departureTime);
});

test("the chat schema passes a future local offset to Routes without changing the instant", async () => {
  const future = new Date(Date.now() + 86_400_000);
  const departureTime = new Date(future.getTime() - 6 * 3_600_000)
    .toISOString()
    .replace("Z", "-06:00");
  const [tool] = await listTools();
  const chatInput = parametersFor(tool!.inputSchema).parse({
    ...input,
    departureTime,
  });
  const fetchMock = spyOn(globalThis, "fetch").mockImplementationOnce(
    async (_url, options) => {
      const body = JSON.parse(String(options?.body));
      expect(body.departureTime).toBe(departureTime);
      expect(Date.parse(body.departureTime)).toBe(future.getTime());
      return Response.json({ routes });
    },
  );
  const result = await callTool(connection, GOOGLE_ROUTES_TOOL, chatInput);
  expect(result.isError).toBe(false);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test("invalid input and an unpinned endpoint spend no Google requests", async () => {
  const fetchMock = spyOn(globalThis, "fetch");
  for (const args of [
    { ...input, origin: "" },
    { ...input, origin: "91,0" },
    { ...input, destination: "place_id:" },
    { ...input, travelMode: "TWO_WHEELER" },
    { ...input, departureTime: "2020-01-01T00:00:00Z" },
    { ...input, departureTime: "tomorrow" },
  ])
    expect((await callTool(connection, GOOGLE_ROUTES_TOOL, args)).isError).toBe(
      true,
    );
  expect(
    (
      await callTool(
        { ...connection, url: "https://example.com" },
        GOOGLE_ROUTES_TOOL,
        input,
      )
    ).isError,
  ).toBe(true);
  expect(
    (await callTool({ url: connection.url }, GOOGLE_ROUTES_TOOL, input))
      .isError,
  ).toBe(true);
  expect((await callTool(connection, "unknown", input)).isError).toBe(true);
  expect(fetchMock).not.toHaveBeenCalled();
});

test("quota refusals, access failures and server failures are not retried or exposed verbatim", async () => {
  for (const status of [429, 403, 500, 302]) {
    const fetchMock = spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(`private vendor detail ${connection.token}`, { status }),
    );
    const result = await callTool(connection, GOOGLE_ROUTES_TOOL, input);
    expect(result.isError).toBe(true);
    expect(result.text).not.toContain(connection.token);
    expect(result.text).not.toContain("private vendor detail");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    mock.restore();
  }
});

test("an empty route, malformed response or network failure is a reported failure", async () => {
  for (const response of [
    Response.json({}),
    Response.json({ routes: [{ duration: "10s" }] }),
    new Response("not json"),
  ]) {
    spyOn(globalThis, "fetch").mockResolvedValueOnce(response);
    expect(
      (await callTool(connection, GOOGLE_ROUTES_TOOL, input)).isError,
    ).toBe(true);
    mock.restore();
  }
  const fetchMock = spyOn(globalThis, "fetch").mockRejectedValueOnce(
    new Error(connection.token),
  );
  const result = await callTool(connection, GOOGLE_ROUTES_TOOL, input);
  expect(result.isError).toBe(true);
  expect(result.text).not.toContain(connection.token);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

const backupInput = { origin: "20.5930,-100.3922", destination: "20.6226,-100.1875" };
const mapsKey = "synthetic-azure-key";

test("Google denial falls back to Azure Maps and preserves the traffic duration and source", async () => {
  const fetchMock = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response("", { status: 403 }))
    .mockImplementationOnce(async (url, options) => {
      const endpoint = new URL(String(url));
      expect(endpoint.hostname).toBe("atlas.microsoft.com");
      expect(endpoint.pathname).toBe("/route/directions");
      expect(endpoint.searchParams.get("api-version")).toBe("2025-01-01");
      expect(endpoint.searchParams.get("subscription-key")).toBe(mapsKey);
      const body = JSON.parse(String(options?.body));
      expect(body.features[0].geometry.coordinates).toEqual([-100.3922, 20.593]);
      expect(body.optimizeRoute).toBe("fastestWithTraffic");
      expect(body.departAt).toBeUndefined();
      return Response.json({
        features: [{ properties: {
          type: "RoutePath", distanceInMeters: 34_200,
          durationTrafficInSeconds: 2500, durationInSeconds: 2200,
        } }],
      });
    });
  const result = await callTool(connection, GOOGLE_ROUTES_TOOL, backupInput, {
    OPENDUET_AZURE_MAPS_KEY: mapsKey,
    OPENDUET_AWS_LOCATION_REGION: "us-east-2",
  });
  expect(result.isError).toBe(false);
  expect(result.text).toContain('"source":"Azure Maps"');
  expect(result.text).toContain('"durationSeconds":2500');
  expect(result.text).toContain('"staticDurationSeconds":2200');
  expect(result.text).not.toContain(mapsKey);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test("Azure failure sends one signed traffic request to Amazon Location", async () => {
  const keys = ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"] as const;
  const previous = keys.map(key => process.env[key]);
  process.env.AWS_ACCESS_KEY_ID = "fixture-access-id";
  process.env.AWS_SECRET_ACCESS_KEY = "fixture-secret-key";
  try {
    const fetchMock = spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("", { status: 429 }))
      .mockResolvedValueOnce(new Response("", { status: 503 }))
      .mockImplementationOnce(async (url, options) => {
        expect(String(url)).toBe("https://routes.geo.us-east-2.amazonaws.com/v2/routes");
        expect(new Headers(options?.headers).get("Authorization")).toContain("/us-east-2/geo-routes/aws4_request");
        const body = JSON.parse(String(options?.body));
        expect(body.DepartNow).toBe(true);
        expect(body.Traffic.Usage).toBe("UseTrafficData");
        expect(body.Origin).toEqual([-100.3922, 20.593]);
        return Response.json({ Routes: [{ Summary: { Distance: 33800, Duration: 1959 } }] });
      });
    const result = await callTool(connection, GOOGLE_ROUTES_TOOL, backupInput, {
      OPENDUET_AZURE_MAPS_KEY: mapsKey,
      OPENDUET_AWS_LOCATION_REGION: "us-east-2",
    });
    expect(result.isError).toBe(false);
    expect(result.text).toContain('"source":"Amazon Location Service"');
    expect(result.text).toContain('"durationSeconds":1959');
    expect(result.text).toContain("HTTP 503");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  } finally {
    keys.forEach((key, i) => {
      const value = previous[i];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    });
  }
});

test("a successful primary request makes no backup calls and unsupported Place IDs stay private", async () => {
  const env = { OPENDUET_AZURE_MAPS_KEY: mapsKey, OPENDUET_AWS_LOCATION_REGION: "us-east-2" };
  const fetchMock = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ routes }))
    .mockResolvedValueOnce(new Response("", { status: 403 }));
  expect((await callTool(connection, GOOGLE_ROUTES_TOOL, backupInput, env)).isError).toBe(false);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const result = await callTool(connection, GOOGLE_ROUTES_TOOL, {
    ...backupInput, origin: "place_id:fixture",
  }, env);
  expect(result.isError).toBe(true);
  expect(result.text).toContain("direcciones o coordenadas");
  expect(fetchMock).toHaveBeenCalledTimes(2);
});
