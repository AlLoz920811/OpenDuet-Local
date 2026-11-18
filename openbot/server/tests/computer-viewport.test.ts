import { expect, test } from "bun:test";
import type { AuditEventInput } from "../src/audit";
import {
  createComputerGateway,
  ActionRefusedError,
} from "../src/computer/gateway";
import { createHeadlessComputerTools } from "../src/computer/headless-tools";
import { createInMemorySnapshotStore } from "../src/computer/snapshot-store";
import { viewportInputSchema } from "../src/computer/schema";
import {
  motionComputerAllows,
  motionProfiles,
} from "../src/openduet/multiagent/motion";
import type { MotionRole } from "../src/openduet/multiagent/motion";
import {
  withApprovalContext,
  type ApprovalCandidate,
} from "../src/approvals/types";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { createComputerRoutes } from "../src/computer/routes";
import type { PolicyStore } from "../src/computer/policy-store";
import { decideFromSnapshot } from "../src/admin/controls";
import { DEFAULT_ENTERPRISE_SETTINGS } from "../src/admin/settings-store";

const size = { width: 390, height: 844 };
function harness(deny = false, human = false) {
  const calls: { path: string; bot: string | null; body: unknown }[] = [];
  const rows: AuditEventInput[] = [],
    reviewed: ApprovalCandidate[] = [];
  const snapshots = createInMemorySnapshotStore();
  const gateway = createComputerGateway({
    provider: {
      name: "test",
      isolation: "per-bot",
      locate: async () => "http://computer.test",
      status: async (botId) => ({ botId, state: "ready" }),
      stop: async () => ({ wasRunning: true }),
      reset: async () => ({ cleared: true }),
      list: async () => [],
    },
    snapshots,
    auditStore: {
      insert: async (row) => {
        rows.push(row);
      },
    },
    policy: () => ({
      mode: "enforce",
      allow: ["true"],
      deny: deny ? ['tool.name == "computer_set_viewport"'] : [],
    }),
    approvalGate: async (candidate) => {
      reviewed.push(candidate);
    },
    fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(url)).pathname;
      calls.push({
        path,
        bot: new Headers(init?.headers).get("x-openbot-bot-id"),
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      if (path === "/snapshot")
        return Response.json({
          snapshotId: 7,
          url: "https://test.invalid/qa",
          title: "QA",
          truncated: false,
          elements: [],
        });
      if (human)
        return Response.json(
          {
            humanHasControl: true,
            error: "A person has control.",
            requestId: "handoff",
          },
          { status: 409 },
        );
      return Response.json({
        previous: { width: 1280, height: 800 },
        viewport: size,
        url: "https://test.invalid/qa",
        snapshotRequired: true,
        emulation: "viewport-only",
      });
    }) as typeof fetch,
  });
  return { gateway, snapshots, calls, rows, reviewed };
}

test("viewport schema is strict, bounded, and available only to existing browser roles", () => {
  expect(viewportInputSchema.parse(size)).toEqual(size);
  for (const input of [
    { ...size, width: 319 },
    { ...size, height: 2561 },
    { ...size, width: 390.5 },
    { ...size, isMobile: true },
  ])
    expect(viewportInputSchema.safeParse(input).success).toBe(false);
  for (const [role, profile] of Object.entries(motionProfiles))
    expect(
      motionComputerAllows(role as MotionRole, "computer_set_viewport"),
    ).toBe(profile.browser);
});

test("denial is audited without sending to the computer or clearing a snapshot", async () => {
  const h = harness(true);
  await h.gateway.snapshot("bot-a");
  h.calls.length = 0;
  await expect(
    h.gateway.setViewport("bot-a", { id: "actor" }, size),
  ).rejects.toBeInstanceOf(ActionRefusedError);
  expect(h.calls).toEqual([]);
  expect(await h.snapshots.load("bot-a")).toBeDefined();
  expect(h.rows.at(-1)).toMatchObject({
    eventType: "computer.action_refused",
    payload: { action: "computer_set_viewport", viewport: size },
  });
});

test("gateway binds bot, validates direct callers, clears only that bot's old refs, and reviews dimensions", async () => {
  const h = harness();
  await h.gateway.snapshot("bot-a");
  await h.gateway.snapshot("bot-b");
  const continuation = {
    runId: "run",
    threadId: "thread",
    toolCallId: "wrapper",
    toolName: "perform_workflow_action",
    args: { workflowId: "workflow" },
    messages: [],
    state: {},
    context: [],
    forwardedProps: {},
  };
  const result = await withApprovalContext(continuation, () =>
    h.gateway.setViewport("bot-a", { id: "actor" }, size),
  );
  expect(result).toMatchObject({
    viewport: size,
    emulation: "viewport-only",
    snapshotRequired: true,
  });
  expect(h.calls.at(-1)).toEqual({
    path: "/viewport",
    bot: "bot-a",
    body: size,
  });
  expect(await h.snapshots.load("bot-a")).toBeUndefined();
  expect(await h.snapshots.load("bot-b")).toBeDefined();
  expect(h.reviewed.at(-1)).toMatchObject({
    toolRef: "computer_set_viewport",
    args: size,
    continuation,
  });
  const count = h.calls.length;
  expect(() =>
    h.gateway.setViewport("bot-a", { id: "actor" }, { ...size, width: 200 }),
  ).toThrow();
  expect(h.calls).toHaveLength(count);
});

test("headless resize retains normal handoff suspension and cancelled requests do not reach gateway", async () => {
  const h = harness(false, true);
  const tool = createHeadlessComputerTools({
    gateway: h.gateway,
    botId: "bot-a",
    actor: { id: "actor" },
  }).find((tool) => tool.definition.name === "computer_set_viewport")!;
  expect(tool.definition.description).toContain("not touch, Safari");
  await expect(
    tool.execute(size, {
      toolCallId: "viewport",
      signal: new AbortController().signal,
    }),
  ).rejects.toBeInstanceOf(HeadlessToolSuspension);
  expect(h.rows.at(-1)).toMatchObject({ eventType: "computer.action_failed" });
  const count = h.calls.length;
  await expect(
    tool.execute(size, {
      toolCallId: "cancelled",
      signal: AbortSignal.abort(),
    }),
  ).rejects.toThrow("stopped");
  expect(h.calls).toHaveLength(count);
});

test("HTTP viewport route enforces ownership and rejects malformed sizes before dispatch", async () => {
  const h = harness();
  const routes = createComputerRoutes(
    h.gateway,
    {} as PolicyStore,
    async (context, next) => {
      context.set("actor", {
        id: "owner",
        email: "owner@example.invalid",
        role: "user",
      });
      await next();
    },
    async (_actor, bot) => bot === "bot-a",
  );
  const request = (bot: string, input: unknown) =>
    routes.request(`http://app.invalid/${bot}/viewport`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    });
  expect((await request("bot-b", size)).status).toBe(404);
  expect((await request("bot-a", { ...size, width: "390" })).status).toBe(400);
  expect(h.calls).toEqual([]);
  const response = await request("bot-a", size);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ viewport: size });
  expect(h.calls.at(-1)?.bot).toBe("bot-a");
});

test("existing cloudBrowser switch governs viewport; it gains no shell/network capability", () => {
  const snapshot = {
    rows: [
      {
        scopeKind: "organization" as const,
        scopeId: "",
        capability: "cloudBrowser",
        allowed: false,
      },
    ],
    admins: new Set<string>(),
    groupsByUser: new Map<string, string[]>(),
    settings: DEFAULT_ENTERPRISE_SETTINGS,
    network: [],
    loadedAt: new Date(),
  };
  const context = {
    tool: { name: "computer_set_viewport" },
    bot: { id: "bot-a" },
    actor: { id: "owner" },
    page: { url: "https://test.invalid/", host: "test.invalid" },
    intent: "read" as const,
    key: "",
    element: { ref: "", role: "", name: "", type: "" },
    file: { path: "", name: "", extension: "" },
    command: "",
    mcp: { server: "", tool: "", effect: "" },
    initiator: { kind: "person", id: "" },
  };
  expect(decideFromSnapshot(snapshot, context)?.matched).toBe(
    "capability:cloudBrowser",
  );
  snapshot.rows[0]!.capability = "cloudComputer";
  expect(decideFromSnapshot(snapshot, context)).toBeNull();
  snapshot.rows[0]!.capability = "cloudNetwork";
  expect(decideFromSnapshot(snapshot, context)).toBeNull();
});
