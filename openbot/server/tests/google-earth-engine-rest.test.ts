import { afterEach, expect, test } from "bun:test";
import { callTool, listTools } from "../src/plugins/google-earth-engine-rest";
import { catalogueEntry, classifyTool } from "../src/plugins/catalogue";
import { transportFor } from "../src/plugins/transport";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});
const connection = {
  url: "https://earthengine.googleapis.com/v1",
  token: JSON.stringify({
    projectId: "example-project",
    serviceAccount:
      "openduet-earth-reader@example-project.iam.gserviceaccount.com",
  }),
};
const auth = async () => "test-short-lived-token";
const args = { latitude: 20.5, longitude: -100.3 };
const embedding = (axis: number) =>
  Object.fromEntries(
    Array.from({ length: 64 }, (_, index) => [
      `A${String(index).padStart(2, "0")}`,
      index === axis ? 1 : 0,
    ]),
  );
const mockFetch = (
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
) => {
  globalThis.fetch = ((url: string | URL | Request, init?: RequestInit) =>
    Promise.resolve(handler(String(url), init))) as typeof fetch;
};
const tile = {
  assets: [{ id: "GOOGLE/SATELLITE_EMBEDDING/V1/ANNUAL/tile_1" }],
};

test("the Earth connector only grants the reviewed read computations", async () => {
  const entry = catalogueEntry("google-earth-engine");
  expect(entry?.transport).toBe("google-earth-engine-rest");
  const tools = await transportFor("google-earth-engine-rest").listTools(
    connection,
  );
  expect(tools.map((tool) => tool.name)).toEqual([
    "sample_alphaearth",
    "compare_alphaearth",
    "compare_alphaearth_area",
  ]);
  expect(classifyTool(entry, "compare_alphaearth", true)).toBe("read");
  expect(classifyTool(entry, "export_image", true, "read")).toBe("write");
  expect((await listTools())[0]?.inputSchema).toBeDefined();
});

test("invalid identities, points, years and arbitrary expressions never authenticate or fetch", async () => {
  let authenticated = 0;
  let fetched = 0;
  mockFetch(() => {
    fetched++;
    return Response.json({});
  });
  const authenticate = async () => {
    authenticated++;
    return "unused";
  };
  const cases = [
    [
      { ...connection, url: "https://evil.test" },
      "sample_alphaearth",
      { ...args, year: 2024 },
    ],
    [
      {
        ...connection,
        token: JSON.stringify({
          projectId: "example-project",
          serviceAccount: "owner@example.test",
        }),
      },
      "sample_alphaearth",
      { ...args, year: 2024 },
    ],
    [connection, "sample_alphaearth", { ...args, latitude: 91, year: 2024 }],
    [connection, "sample_alphaearth", { ...args, year: 2026 }],
    [
      connection,
      "sample_alphaearth",
      { ...args, year: 2024, expression: "unbounded" },
    ],
    [
      connection,
      "compare_alphaearth",
      { ...args, fromYear: 2024, toYear: 2023 },
    ],
    [connection, "delete_asset", { ...args, year: 2024 }],
  ] as const;
  for (const [target, tool, input] of cases)
    expect((await callTool(target, tool, input, authenticate)).isError).toBe(
      true,
    );
  expect(authenticated).toBe(0);
  expect(fetched).toBe(0);
});

test("comparison computes only one fixed point and returns genuine vector similarity", async () => {
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  mockFetch((url, init) => {
    requests.push({ url, init });
    return Response.json(
      url.includes(":listAssets")
        ? tile
        : { result: { "2023": embedding(0), "2024": embedding(1) } },
    );
  });
  const result = await callTool(
    connection,
    "compare_alphaearth",
    { ...args, fromYear: 2023, toYear: 2024 },
    auth,
  );
  expect(result.isError).toBe(false);
  expect(result.text).toContain('"cosineSimilarity":0');
  expect(result.text).toContain('"resolutionMeters":10');
  expect(result.text).toContain("no identifica por sí sola");
  expect(requests).toHaveLength(3);
  const first = new URL(requests[0]!.url);
  expect(first.pathname).toBe(
    "/v1/projects/earthengine-public/assets/GOOGLE/SATELLITE_EMBEDDING/V1/ANNUAL:listAssets",
  );
  expect(first.searchParams.get("filter")).toContain("2023-01-01");
  expect(first.searchParams.get("filter")).toContain("intersects(");
  expect(first.searchParams.get("pageSize")).toBe("2");
  const compute = requests[2]!;
  expect(compute.url).toBe(
    "https://earthengine.googleapis.com/v1/projects/example-project/value:compute",
  );
  const body = JSON.parse(compute.init!.body as string);
  const samples = body.expression.values.samples.dictionaryValue.values;
  const reduction = samples["2023"].functionInvocationValue;
  expect(reduction.functionName).toBe("Image.reduceRegion");
  expect(reduction.arguments.maxPixels.constantValue).toBe(64);
  expect(reduction.arguments.scale.constantValue).toBe(10);
  expect(
    reduction.arguments.geometry.functionInvocationValue.arguments.coordinates
      .constantValue,
  ).toEqual([-100.3, 20.5]);
  expect(compute.init!.redirect).toBe("error");
});

test("missing coverage, malformed bands and zero vectors are failures, not no-change claims", async () => {
  for (const response of [
    { list: { assets: [] }, computed: {} },
    { list: tile, computed: { result: { "2024": { A00: 1 } } } },
    {
      list: tile,
      computed: { result: { "2023": embedding(-1), "2024": embedding(0) } },
    },
  ]) {
    mockFetch((url) =>
      Response.json(
        url.includes(":listAssets") ? response.list : response.computed,
      ),
    );
    const input =
      "2023" in (response.computed.result ?? {})
        ? { ...args, fromYear: 2023, toYear: 2024 }
        : { ...args, year: 2024 };
    const result = await callTool(
      connection,
      "fromYear" in input ? "compare_alphaearth" : "sample_alphaearth",
      input,
      auth,
    );
    expect(result.isError).toBe(true);
    expect(result.text).not.toContain('"cosineSimilarity"');
  }
});

test("authentication, quota, vendor and network failures do not leak secrets or retry", async () => {
  for (const status of [403, 429, 500]) {
    let requests = 0;
    mockFetch(() => {
      requests++;
      return new Response("SECRET_TOKEN", { status });
    });
    const result = await callTool(
      connection,
      "sample_alphaearth",
      { ...args, year: 2024 },
      auth,
    );
    expect(result.isError).toBe(true);
    expect(result.text).not.toContain("SECRET_TOKEN");
    expect(requests).toBe(1);
  }
  mockFetch(() => {
    throw new Error("Earth Engine SECRET_TOKEN");
  });
  expect(
    (
      await callTool(
        connection,
        "sample_alphaearth",
        { ...args, year: 2024 },
        auth,
      )
    ).text,
  ).not.toContain("SECRET_TOKEN");
  const noAuth = await callTool(
    connection,
    "sample_alphaearth",
    { ...args, year: 2024 },
    async () => {
      throw new Error("SECRET_TOKEN");
    },
  );
  expect(noAuth.isError).toBe(true);
  expect(noAuth.text).not.toContain("SECRET_TOKEN");
});
