import { expect, test } from "bun:test";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { eq } from "drizzle-orm";
import { computerAccessCheck } from "../src/agents/computer-access";
import { createAgentProfileStore } from "../src/agents/profile-store";
import { createRequireUser } from "../src/auth/guards";
import { createChannelStore } from "../src/channels/routes";
import { createThreadIdentity } from "../src/channels/thread-identity";
import type { ComputerGateway } from "../src/computer/gateway";
import { createComputerRoutes } from "../src/computer/routes";
import { createPolicyStore, DEFAULT_ACTION_POLICY } from "../src/computer/policy-store";
import { createDatabase } from "../src/db/client";
import { agents, channels, users, workItems } from "../src/db/schema";
import { testDatabaseUrl } from "./support/database";

test("authenticated users get folders only on computers owned by their own Bots", async () => {
  const db = createDatabase(testDatabaseUrl());
  const origin = "http://localhost:39092";
  const auth = betterAuth({
    baseURL: origin, secret: "workspace-isolation-synthetic-fixture-signing-secret",
    database: memoryAdapter({ user: [], session: [], account: [], verification: [] }),
    emailAndPassword: { enabled: true },
  });
  const userIds: string[] = [];
  const botIds: string[] = [];
  const workspaceJobs: string[] = [];
  const channelIds: string[] = [];
  try {
    async function account(name: string) {
      const signup = await auth.api.signUpEmail({
        body: { name, email: name + "-" + crypto.randomUUID() + "@example.test", password: "isolated-fixture-password" },
        asResponse: true,
      });
      expect(signup.ok).toBe(true);
      const cookie = signup.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
      const session = await auth.api.getSession({ headers: new Headers({ cookie }) });
      const actor = { id: session!.user.id, role: "user" as const };
      await db.insert(users).values({ id: actor.id, email: session!.user.email });
      userIds.push(actor.id);
      return { actor, headers: { cookie, origin, "content-type": "application/json" } };
    }
    const [alice, bob] = await Promise.all([account("owner-a"), account("owner-b")]);
    const profiles = createAgentProfileStore(db, new URL("https://fixture.example.test/ag-ui"));
    const createBot = async (actor: typeof alice.actor, visibility: "private" | "public") => {
      const bot = await profiles.create(actor, { name: "Computer test", title: "Prueba", roleDescription: "Prueba", visibility });
      botIds.push(bot.id);
      return bot.id;
    };
    const [aliceBot, bobBot, visibleBot] = await Promise.all([
      createBot(alice.actor, "private"), createBot(bob.actor, "private"), createBot(alice.actor, "public"),
    ]);
    const channelStore = createChannelStore(db, profiles, createThreadIdentity("test"), "per-bot", true);
    for (const [actor, bot, hasFolder] of [
      [alice.actor, aliceBot, true], [bob.actor, bobBot, true], [bob.actor, visibleBot, false],
    ] as const) {
      const chat = await channelStore.create(actor, [bot]);
      channelIds.push(chat.id);
      const [row] = await db.select({ folder: channels.workspaceFolder }).from(channels).where(eq(channels.id, chat.id));
      const key = chat.id + ":" + bot;
      workspaceJobs.push(key);
      const [job] = await db.select().from(workItems).where(eq(workItems.key, key));
      expect(!!row?.folder).toBe(hasFolder);
      if (hasFolder) expect(job?.payload.ownerUserId).toBe(actor.id);
      else expect(job).toBeUndefined();
    }
    const protect = createRequireUser(auth, { rolesForUser: async id => [id === bob.actor.id ? "admin" : "user"] });
    const called: [string, string][] = [];
    const gateway = {
      readFile: async (bot: string, actor: { id: string }) => {
        called.push([bot, actor.id]);
        return { text: "fixture", bytes: 7 };
      },
    } as unknown as ComputerGateway;
    const routes = createComputerRoutes(gateway, createPolicyStore(DEFAULT_ACTION_POLICY), protect, computerAccessCheck(profiles, true));
    const read = (bot: string, headers: HeadersInit = {}) => routes.request(origin + "/" + bot + "/files/read", {
      method: "POST", headers, body: JSON.stringify({ path: "fixture.txt" }),
    });
    expect((await read(aliceBot, alice.headers)).status).toBe(200);
    expect((await read(bobBot, bob.headers)).status).toBe(200);
    expect((await read(aliceBot, bob.headers)).status).toBe(404);
    expect((await read(visibleBot, bob.headers)).status).toBe(404);
    expect((await read(aliceBot)).status).toBe(401);
    expect(called).toEqual([[aliceBot, alice.actor.id], [bobBot, bob.actor.id]]);
  } finally {
    for (const key of workspaceJobs) await db.delete(workItems).where(eq(workItems.key, key));
    for (const id of channelIds) await db.delete(channels).where(eq(channels.id, id));
    for (const id of botIds) await db.delete(agents).where(eq(agents.id, id));
    for (const id of userIds) await db.delete(users).where(eq(users.id, id));
    await db.$client.close();
  }
}, 15_000);
