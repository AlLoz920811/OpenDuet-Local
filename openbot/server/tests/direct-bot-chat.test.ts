import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import {
  createAgentProfileStore,
  AgentNotFoundError,
} from "../src/agents/profile-store";
import {
  createDirectBotChat,
  createDirectBotChatRoutes,
  DirectBotChatRefused,
} from "../src/channels/direct-bot-chat";
import { createChannelStore } from "../src/channels/routes";
import { createThreadIdentity } from "../src/channels/thread-identity";
import type { ThreadReader } from "../src/channels/thread-routes";
import type { AppVariables } from "../src/auth/guards";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  channels,
  intelligenceChannelMappings,
  users,
} from "../src/db/schema";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const profiles = createAgentProfileStore(
  database,
  new URL("https://agent.example/ag-ui"),
);
const store = createChannelStore(
  database,
  profiles,
  createThreadIdentity("direct-bot-test"),
);
const prefix = `direct-bot-${randomUUID()}`;
const owner = { id: `${prefix}-owner`, role: "user" as const };
const other = { id: `${prefix}-other`, role: "user" as const };
const bot = `${prefix}-public`;
const privateBot = `${prefix}-private`;
const created: string[] = [];
const trackedStore = {
  ...store,
  create: async (...args: Parameters<typeof store.create>) => {
    const channel = await store.create(...args);
    created.push(channel.id);
    return channel;
  },
};
const resolver = (readThread: ThreadReader) =>
  createDirectBotChat({
    database,
    profiles,
    channels: trackedStore,
    readThread,
  });

beforeAll(async () => {
  await database
    .insert(users)
    .values(
      [owner, other].map(({ id }) => ({
        id,
        email: `${id}@example.test`,
        name: "Synthetic approval test",
      })),
    );
  for (const [id, visibility] of [
    [bot, "public"],
    [privateBot, "private"],
  ] as const) {
    await database
      .insert(agents)
      .values({
        id,
        name: id,
        type: "remote_ag_ui",
        configuration: { endpoint: "https://agent.example/ag-ui" },
      });
    await database
      .insert(agentProfiles)
      .values({
        agentId: id,
        ownerUserId: owner.id,
        title: "Test",
        roleDescription: "Synthetic test",
        avatarSeed: id,
        visibility,
      });
  }
});
afterAll(async () => {
  if (created.length)
    await database.delete(channels).where(inArray(channels.id, created));
  await database
    .delete(agentProfiles)
    .where(inArray(agentProfiles.agentId, [bot, privateBot]));
  await database.delete(agents).where(inArray(agents.id, [bot, privateBot]));
  await database.delete(users).where(inArray(users.id, [owner.id, other.id]));
  await database.$client.close();
});

test("new /bot conversations carry a durable user and Bot mapping", async () => {
  const channel = await resolver(async () => {
    throw new Error("must not read new history");
  })(owner, bot);
  expect(channel.agentIds).toEqual([bot]);
  const [mapping] = await database
    .select()
    .from(intelligenceChannelMappings)
    .where(eq(intelligenceChannelMappings.threadId, channel.threadId));
  expect(mapping).toMatchObject({ userId: owner.id, channelId: channel.id });
});

test("concurrent legacy adoption preserves its thread and creates only one channel", async () => {
  const threadId = randomUUID();
  const reads: unknown[] = [];
  const open = resolver(async (...args) => {
    reads.push(args);
    return "known";
  });
  const result = await Promise.all([
    open(owner, bot, threadId),
    open(owner, bot, threadId),
  ]);
  expect(result[0]?.id).toBe(result[1]?.id);
  expect(result[0]?.threadId).toBe(threadId);
  expect(reads).toEqual([[threadId, owner.id]]);
});

test("unrecognized history starts a fresh mapped thread, never the submitted ID", async () => {
  const unknown = randomUUID();
  expect(
    (await resolver(async () => "unknown")(owner, bot, unknown)).threadId,
  ).not.toBe(unknown);
});

test("a history outage leaves the legacy thread unmapped and creates nothing", async () => {
  const before = created.length;
  await expect(
    resolver(async () => {
      throw new Error("synthetic outage");
    })(owner, bot, randomUUID()),
  ).rejects.toThrow("synthetic outage");
  expect(created).toHaveLength(before);
});

test("a different user cannot adopt an existing thread, even with access to the same Bot", async () => {
  const channel = await trackedStore.create(owner, [bot]);
  await expect(
    resolver(async () => "known")(other, bot, channel.threadId),
  ).rejects.toBeInstanceOf(DirectBotChatRefused);
  expect((await store.get(owner, channel.id))?.threadId).toBe(channel.threadId);
});

test("an existing thread cannot be reassigned to another Bot", async () => {
  const channel = await trackedStore.create(owner, [bot]);
  await expect(
    resolver(async () => "known")(owner, privateBot, channel.threadId),
  ).rejects.toBeInstanceOf(DirectBotChatRefused);
});

test("a deleted conversation cannot be resurrected by submitting its thread", async () => {
  const channel = await trackedStore.create(owner, [bot]);
  await store.softDelete(owner, channel.id);
  await expect(
    resolver(async () => "known")(owner, bot, channel.threadId),
  ).rejects.toBeInstanceOf(DirectBotChatRefused);
});

test("both fresh and legacy paths enforce private Bot access", async () => {
  const open = resolver(async () => "known");
  await expect(open(other, privateBot)).rejects.toBeInstanceOf(
    AgentNotFoundError,
  );
  await expect(open(other, privateBot, randomUUID())).rejects.toBeInstanceOf(
    AgentNotFoundError,
  );
});

test("the API binds the actor to the session and rejects injected identity", async () => {
  const app = new Hono<{ Variables: AppVariables }>();
  const calls: unknown[] = [];
  app.route(
    "/",
    createDirectBotChatRoutes(
      async (...args) => {
        calls.push(args);
        return store.create(args[0], [args[1]]).then((channel) => {
          created.push(channel.id);
          return channel;
        });
      },
      async (context, next) => {
        context.set("actor", owner);
        await next();
      },
    ),
  );
  expect(
    (
      await app.request(`/${bot}`, {
        method: "POST",
        body: JSON.stringify({ actorId: other.id }),
        headers: { "content-type": "application/json" },
      })
    ).status,
  ).toBe(400);
  expect(calls).toHaveLength(0);
  expect(
    (
      await app.request(`/${bot}`, {
        method: "POST",
        body: "{}",
        headers: { "content-type": "application/json" },
      })
    ).status,
  ).toBe(200);
  expect(calls).toEqual([[owner, bot, undefined]]);
});

test("the API sanitizes unexpected storage and upstream errors", async () => {
  const routes = createDirectBotChatRoutes(
    async () => {
      throw new Error("private diagnostic");
    },
    async (context, next) => {
      context.set("actor", owner);
      await next();
    },
  );
  const response = await routes.request(`/${bot}`, {
    method: "POST",
    body: "{}",
    headers: { "content-type": "application/json" },
  });
  expect(response.status).toBe(502);
  expect(await response.text()).not.toContain("private diagnostic");
});
