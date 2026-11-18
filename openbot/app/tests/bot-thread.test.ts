import { afterEach, expect, test } from "bun:test";
import {
  botThreadKey,
  openBotConversation,
} from "../src/lib/copilot/bot-thread";

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});
const channel = {
  id: "channel-1",
  name: "Bot",
  agentIds: ["bot-a"],
  threadId: "old-thread",
  active: true,
  lastMessageAt: null,
};
function respond(response: () => Promise<Response>) {
  global.fetch = Object.assign(response, {
    preconnect: originalFetch.preconnect,
  }) as typeof fetch;
}

test("remembered threads keep the legacy per-Bot storage key", () => {
  expect(botThreadKey("bot-a")).toBe("openbot.bot-thread.bot-a");
  expect(botThreadKey("bot-a")).not.toBe(botThreadKey("bot-b"));
});

test("opens an owned conversation while retaining the existing thread", async () => {
  let request: unknown;
  global.fetch = Object.assign(
    async (url: unknown, init?: RequestInit) => {
      request = { url, body: JSON.parse(String(init?.body)) };
      return Response.json({ channel });
    },
    { preconnect: originalFetch.preconnect },
  ) as typeof fetch;
  expect(await openBotConversation("bot-a", "old-thread")).toEqual(channel);
  expect(request).toEqual({
    url: "/api/bot-chat/bot-a",
    body: { threadId: "old-thread" },
  });
});

test("a new conversation never sends a remembered thread", async () => {
  let body: unknown;
  global.fetch = Object.assign(
    async (_url: unknown, init?: RequestInit) => {
      body = JSON.parse(String(init?.body));
      return Response.json({ channel });
    },
    { preconnect: originalFetch.preconnect },
  ) as typeof fetch;
  await openBotConversation("bot-a");
  expect(body).toEqual({});
});

test.each([403, 502])(
  "an HTTP %s does not fall back to an unowned random thread",
  async (status) => {
    respond(async () => Response.json({ error: "refused" }, { status }));
    await expect(openBotConversation("bot-a", "old-thread")).rejects.toThrow(
      "historial sigue guardado",
    );
  },
);

test("a response belonging to a different Bot is rejected", async () => {
  respond(async () =>
    Response.json({ channel: { ...channel, agentIds: ["bot-b"] } }),
  );
  await expect(openBotConversation("bot-a")).rejects.toThrow("verificar");
});
