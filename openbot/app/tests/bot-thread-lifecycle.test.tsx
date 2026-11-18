import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { botThreadKey, useBotThread } from "../src/lib/copilot/bot-thread";

beforeAll(() => GlobalRegistrator.register());
const originalFetch = global.fetch;
afterEach(() => {
  cleanup();
  localStorage.clear();
  global.fetch = originalFetch;
});
afterAll(() => GlobalRegistrator.unregister());
const conversation = (bot = "bot-a", thread = "old-thread") => ({
  id: `channel-${thread}`,
  name: bot,
  agentIds: [bot],
  threadId: thread,
  active: true,
  lastMessageAt: null,
});
function respond(
  fn: (url: string, body: Record<string, unknown>) => Promise<Response>,
) {
  global.fetch = Object.assign(
    async (url: unknown, init?: RequestInit) =>
      fn(String(url), JSON.parse(String(init?.body))),
    { preconnect: originalFetch.preconnect },
  ) as typeof fetch;
}

test("opening adopts the saved thread without discarding its history", async () => {
  localStorage.setItem(botThreadKey("bot-a"), "old-thread");
  const calls: unknown[] = [];
  respond(async (url, body) => {
    calls.push({ url, body });
    return Response.json({ channel: conversation() });
  });
  const hook = renderHook(() => useBotThread("bot-a"));
  await waitFor(() =>
    expect(hook.result.current.channel?.threadId).toBe("old-thread"),
  );
  expect(calls).toEqual([
    { url: "/api/bot-chat/bot-a", body: { threadId: "old-thread" } },
  ]);
  expect(localStorage.getItem(botThreadKey("bot-a"))).toBe("old-thread");
});

test("an outage keeps storage intact, disables unowned chat, and can be retried", async () => {
  localStorage.setItem(botThreadKey("bot-a"), "old-thread");
  let failing = true;
  respond(async () =>
    failing
      ? Response.json({}, { status: 502 })
      : Response.json({ channel: conversation() }),
  );
  const hook = renderHook(() => useBotThread("bot-a"));
  await waitFor(() =>
    expect(hook.result.current.error).toContain("historial sigue guardado"),
  );
  expect(hook.result.current.channel).toBeUndefined();
  expect(localStorage.getItem(botThreadKey("bot-a"))).toBe("old-thread");
  failing = false;
  act(() => hook.result.current.retry());
  await waitFor(() =>
    expect(hook.result.current.channel?.threadId).toBe("old-thread"),
  );
  expect(hook.result.current.error).toBeNull();
});

test("New chat preserves the current conversation on failure and replaces it only on success", async () => {
  localStorage.setItem(botThreadKey("bot-a"), "old-thread");
  let failNew = true;
  respond(async (_url, body) =>
    body.threadId
      ? Response.json({ channel: conversation() })
      : failNew
        ? Response.json({}, { status: 502 })
        : Response.json({ channel: conversation("bot-a", "new-thread") }),
  );
  const hook = renderHook(() => useBotThread("bot-a"));
  await waitFor(() =>
    expect(hook.result.current.channel?.threadId).toBe("old-thread"),
  );
  act(() => hook.result.current.startNew());
  await waitFor(() => expect(hook.result.current.error).toBeTruthy());
  expect(hook.result.current.channel?.threadId).toBe("old-thread");
  expect(localStorage.getItem(botThreadKey("bot-a"))).toBe("old-thread");
  failNew = false;
  act(() => hook.result.current.startNew());
  await waitFor(() =>
    expect(hook.result.current.channel?.threadId).toBe("new-thread"),
  );
  expect(localStorage.getItem(botThreadKey("bot-a"))).toBe("new-thread");
});

test("a late response cannot replace the conversation after switching Bots", async () => {
  const pending = new Map<string, (response: Response) => void>();
  respond(
    async (url) =>
      new Promise<Response>((resolve) => pending.set(url, resolve)),
  );
  const hook = renderHook(({ bot }) => useBotThread(bot), {
    initialProps: { bot: "bot-a" },
  });
  await waitFor(() => expect(pending.has("/api/bot-chat/bot-a")).toBe(true));
  hook.rerender({ bot: "bot-b" });
  await waitFor(() => expect(pending.has("/api/bot-chat/bot-b")).toBe(true));
  await act(async () => {
    pending.get("/api/bot-chat/bot-b")?.(
      Response.json({ channel: conversation("bot-b", "b-thread") }),
    );
  });
  await waitFor(() =>
    expect(hook.result.current.channel?.threadId).toBe("b-thread"),
  );
  await act(async () => {
    pending.get("/api/bot-chat/bot-a")?.(
      Response.json({ channel: conversation() }),
    );
  });
  expect(hook.result.current.channel?.threadId).toBe("b-thread");
  expect(localStorage.getItem(botThreadKey("bot-a"))).toBeNull();
});
