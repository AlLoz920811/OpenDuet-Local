import { expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import type { AppVariables } from "../src/auth/guards";
import {
  ActionRefusedError,
  createComputerGateway,
  type ComputerGateway,
} from "../src/computer/gateway";
import { createHeadlessComputerTools } from "../src/computer/headless-tools";
import type { PolicyStore } from "../src/computer/policy-store";
import type { ComputerProvider } from "../src/computer/provider";
import { createComputerRoutes } from "../src/computer/routes";
import {
  readFileInputSchema,
  type ReadFileInput,
} from "../src/computer/schema";

const response = {
  path: "notes.txt",
  text: "🌳",
  bytes: 8,
  truncated: true,
  range: {
    offset: 1,
    limit: 1,
    nextOffset: 2,
    totalCharacters: 5,
    unit: "unicode_code_points",
  },
};

test("headless schema exposes bounded ranges and passes them to the same gateway", async () => {
  const inputs: ReadFileInput[] = [];
  const gateway = {
    readFile: async (_bot: string, _actor: unknown, input: ReadFileInput) => {
      inputs.push(input);
      return response;
    },
  } as unknown as ComputerGateway;
  const tool = createHeadlessComputerTools({
    gateway,
    botId: "bot",
    actor: { id: "test" },
  }).find((item) => item.definition.name === "computer_read_file")!;
  const context = { toolCallId: "range", signal: new AbortController().signal };
  expect(
    await tool.execute({ path: "notes.txt", offset: 1, limit: 1 }, context),
  ).toMatchObject(response);
  expect(inputs).toEqual([{ path: "notes.txt", offset: 1, limit: 1 }]);
  await expect(
    tool.execute({ path: "notes.txt", limit: 16001 }, context),
  ).rejects.toThrow();
  expect(inputs).toHaveLength(1);
  expect(readFileInputSchema.parse({ path: "notes.txt" })).toEqual({
    path: "notes.txt",
  });
});

test("authenticated read route retains range fields and rejects invalid input before gateway", async () => {
  const inputs: ReadFileInput[] = [];
  const gateway = {
    readFile: async (_bot: string, _actor: unknown, input: ReadFileInput) => {
      inputs.push(input);
      return response;
    },
  } as unknown as ComputerGateway;
  const user: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    context.set("actor", {
      id: "test",
      email: "test@example.test",
      role: "user",
    });
    await next();
  };
  const routes = createComputerRoutes(
    gateway,
    {} as PolicyStore,
    user,
    async () => true,
  );
  const request = (body: unknown) =>
    routes.request("http://test/bot/files/read", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  expect(
    (await request({ path: " notes.txt ", offset: 1, limit: 1 })).status,
  ).toBe(200);
  expect(inputs).toEqual([{ path: "notes.txt", offset: 1, limit: 1 }]);
  for (const body of [
    { path: "notes.txt", offset: -1 },
    { path: "notes.txt", limit: 0 },
    { path: "notes.txt", offset: "1" },
    { path: "notes.txt", limit: null },
  ])
    expect((await request(body)).status).toBe(400);
  expect(inputs).toHaveLength(1);
});

test("gateway and transport retain range metadata and the original file permission gate", async () => {
  const requests: { path: string; body: unknown }[] = [];
  const provider: ComputerProvider = {
    name: "synthetic",
    isolation: "per-bot",
    locate: async () => "http://agent-computer:4100",
    status: async (botId) => ({ botId, state: "ready" }),
    stop: async () => ({ wasRunning: false }),
    reset: async () => ({ cleared: false }),
    list: async () => [],
  };
  const gateway = createComputerGateway({
    provider,
    policy: () => ({
      mode: "enforce",
      allow: ["true"],
      deny: ['contains(file.path, "private")'],
    }),
    auditStore: { insert: async () => {} },
    fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
      requests.push({
        path: String(url),
        body: JSON.parse(String(init?.body)),
      });
      return Response.json(response);
    }) as typeof fetch,
  });
  const result = await gateway.readFile(
    "bot",
    { id: "test" },
    { path: "notes.txt", offset: 1, limit: 1 },
  );
  expect(requests).toEqual([
    {
      path: "http://agent-computer:4100/files/read",
      body: { path: "notes.txt", offset: 1, limit: 1 },
    },
  ]);
  expect(result.range).toEqual(response.range);
  expect(result.text).toBe(response.text);
  expect(result.untrusted).toBeDefined();
  await expect(
    gateway.readFile(
      "bot",
      { id: "test" },
      { path: "private.txt", offset: 1, limit: 1 },
    ),
  ).rejects.toThrow(ActionRefusedError);
  await expect(
    gateway.readFile("bot", { id: "test" }, { path: "notes.txt", limit: -1 }),
  ).rejects.toThrow();
  expect(requests).toHaveLength(1);
});
