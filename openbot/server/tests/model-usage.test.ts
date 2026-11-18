import { expect, setSystemTime, test } from "bun:test";
import { ModelBudget, modelBudgetPolicy } from "@openbot/shared/model-budget";
import type { MiddlewareHandler } from "hono";
import type { AppVariables } from "../src/auth/guards";
import {
  createModelUsageRoutes,
  createUsageReader,
} from "../src/openduet/model-usage";

test("usage requires a signed-in administrator", async () => {
  let reads = 0;
  const guard: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    const role = context.req.header("test-role");
    if (!role) return context.json({ error: "Unauthorized" }, 401);
    context.set("actor", {
      id: "test",
      email: "test@example.test",
      role: role === "admin" ? "admin" : "user",
    });
    await next();
  };
  const app = createModelUsageRoutes(guard, async () => {
    reads += 1;
    return { sampledAt: 1, sources: [] };
  });
  expect((await app.request("/")).status).toBe(401);
  expect(
    (await app.request("/", { headers: { "test-role": "user" } })).status,
  ).toBe(403);
  expect(reads).toBe(0);
  const response = await app.request("/", {
    headers: { "test-role": "admin" },
  });
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(reads).toBe(1);
});

test("offline harness is unavailable and parallel dashboard polls share the request", async () => {
  let calls = 0;
  const read = createUsageReader(
    {
      alsoRun: new URL("http://localhost:4201/ag-ui"),
      token: "secret-test-token",
    },
    (async (url, init) => {
      calls += 1;
      expect(String(url)).toBe("http://localhost:4201/usage");
      expect(new Headers(init?.headers).get("x-openbot-agent-token")).toBe(
        "secret-test-token",
      );
      expect(init?.redirect).toBe("error");
      throw new Error("secret-test-token");
    }) as typeof fetch,
    () => [],
  );
  const [a, b] = await Promise.all([read(), read()]);
  expect(a).toEqual(b);
  expect(calls).toBe(1);
  expect(a.sources[1]).toMatchObject({ available: false, models: [] });
  expect(JSON.stringify(a)).not.toContain("secret-test-token");
});

test("bundled and selected harnesses report separately, deduplicate endpoints and strip extra fields", async () => {
  const remoteNow = Date.now() + 100_000;
  const budget = new ModelBudget(modelBudgetPolicy("anthropic", {}), {
    now: () => remoteNow,
    wait: async () => {},
  });
  budget.observe({ "retry-after": "90" }, 429);
  let calls = 0;
  const request = (async () => {
    calls += 1;
    return Response.json({
      models: [
        {
          ...budget.snapshot(),
          id: "1",
          model: "claude-test",
          provider: "anthropic",
          endpoint: "secret-url",
        },
      ],
    });
  }) as unknown as typeof fetch;
  const endpoint = new URL("http://localhost:4201/ag-ui");
  const report = await createUsageReader(
    { endpoint, alsoRun: endpoint, token: "test" },
    request,
    () => [],
  )();
  expect(calls).toBe(1);
  expect(report.sources[1].available).toBe(true);
  expect(
    report.sources[1].models[0].readyAt - report.sampledAt,
  ).toBeGreaterThan(89_000);
  expect(
    report.sources[1].models[0].readyAt - report.sampledAt,
  ).toBeLessThanOrEqual(90_000);
  expect(JSON.stringify(report)).not.toContain("secret-url");
  const separate = await createUsageReader(
    {
      endpoint,
      alsoRun: new URL("http://localhost:4202/ag-ui"),
      token: "test",
    },
    request,
    () => [],
  )();
  expect(separate.sources).toHaveLength(3);
});

test("a disconnected harness keeps known models without stale measurements and recovers on the next poll", async () => {
  const started = Date.now();
  let connected = true;
  const budget = new ModelBudget(modelBudgetPolicy("anthropic", {}));
  const read = createUsageReader(
    { endpoint: new URL("http://localhost:4201/ag-ui"), token: "test" },
    (async () => {
      if (!connected) throw new Error("Offline");
      return Response.json({
        models: [
          {
            ...budget.snapshot(),
            id: "1",
            provider: "anthropic",
            model: "custom-model",
            requests: 2,
            reportedResponses: 2,
          },
        ],
      });
    }) as unknown as typeof fetch,
    () => [],
    () => [],
  );
  try {
    const first = await read();
    expect(first.catalog?.[0].status).toBe("active");
    connected = false;
    setSystemTime(started + 3_000);
    const offline = await read();
    expect(offline.catalog?.[0]).toMatchObject({
      model: "custom-model",
      status: "unavailable",
      measurements: [{ snapshot: null }],
    });
    connected = true;
    setSystemTime(started + 6_000);
    expect((await read()).catalog?.[0].status).toBe("active");
  } finally {
    setSystemTime();
  }
});
