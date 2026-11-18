import { afterEach, expect, test } from "bun:test";
import { catalogueEntry } from "../src/plugins/catalogue";
import { callCalendarTool } from "../src/plugins/google-calendar-write";
import { shareTargetOf } from "../src/plugins/share-target";
import { listTools, callTool as teamsCall } from "../src/plugins/teams-rest";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});
const connection = { url: "https://www.googleapis.com", token: "test-only" };
function fake(body: unknown = { id: "event1", etag: '"2"' }, status = 200) {
  const seen: { url: URL; init?: RequestInit }[] = [];
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    seen.push({ url: new URL(String(url)), init });
    return Response.json(body, { status });
  }) as typeof fetch;
  return seen;
}
const event = {
  summary: "Prueba aislada",
  start: "2026-11-11T10:00:00-06:00",
  end: "2026-11-11T11:00:00-06:00",
  requestId: "abcdef12345",
};
test("Calendar creates an idempotent personal event with no notifications", async () => {
  const seen = fake();
  expect(
    (await callCalendarTool(connection, "calendar_create_event", event))
      .isError,
  ).toBe(false);
  expect(seen[0].init?.method).toBe("POST");
  expect(seen[0].url.searchParams.get("sendUpdates")).toBe("none");
  expect(JSON.parse(String(seen[0].init?.body))).toEqual({
    summary: event.summary,
    start: { dateTime: event.start },
    end: { dateTime: event.end },
    id: event.requestId,
    reminders: { useDefault: false },
  });
});
test("Calendar rejects invalid dates, silent timezone inference, guests and empty edits before network", async () => {
  const seen = fake();
  for (const args of [
    { ...event, end: event.start },
    { ...event, start: "2026-11-11T10:00:00" },
    { ...event, start: "2026-02-30", end: "2026-03-03" },
    { ...event, attendees: [{ email: "test@example.com" }] },
  ])
    expect(
      (await callCalendarTool(connection, "calendar_create_event", args))
        .isError,
    ).toBe(true);
  expect(
    (
      await callCalendarTool(connection, "calendar_update_event", {
        eventId: "event1",
        etag: '"1"',
      })
    ).isError,
  ).toBe(true);
  expect(seen).toHaveLength(0);
});
test("Calendar patches only intended fields and refuses stale versions without retries", async () => {
  const seen = fake({}, 412);
  const result = await callCalendarTool(connection, "calendar_update_event", {
    eventId: "a/b",
    etag: '"1"',
    summary: "Cambio",
  });
  expect(result.isError).toBe(true);
  expect(result.text).toContain("cambió");
  expect(seen).toHaveLength(1);
  expect(seen[0].url.pathname).toEndWith("/a%2Fb");
  expect(seen[0].init?.method).toBe("PATCH");
  expect(new Headers(seen[0].init?.headers).get("if-match")).toBe('"1"');
  expect(JSON.parse(String(seen[0].init?.body))).toEqual({ summary: "Cambio" });
});
test("Teams refuses arbitrary pagination hosts and other conversations", async () => {
  const seen = fake();
  for (const pageUrl of [
    "https://evil.example/v1.0/me/chats",
    "https://graph.microsoft.com/v1.0/me/messages",
    "https://graph.microsoft.com@evil.example/v1.0/me/chats",
  ])
    expect(
      (await teamsCall(connection, "teams_list_chats", { pageUrl })).isError,
    ).toBe(true);
  expect(seen).toHaveLength(0);
});
test("Teams sends plain text to the specific chat and preserves sharing approvals", async () => {
  const seen = fake({ id: "message1" });
  const args = { chatId: "chat1", content: "Texto de prueba" };
  expect(
    (await teamsCall(connection, "teams_send_chat_message", args)).isError,
  ).toBe(false);
  expect(seen[0].url.href).toBe(
    "https://graph.microsoft.com/v1.0/chats/chat1/messages",
  );
  expect(JSON.parse(String(seen[0].init?.body))).toEqual({
    body: { contentType: "text", content: args.content },
  });
  expect(
    shareTargetOf("microsoft-teams", "teams_send_chat_message", args)?.content,
  ).toBe(args.content);
});
test("Teams lists bounded messages, next page and meaningful authorization errors", async () => {
  fake({
    value: [
      { id: "m1", body: { contentType: "text", content: "a".repeat(4100) } },
    ],
    "@odata.nextLink":
      "https://graph.microsoft.com/v1.0/chats/c/messages?$skiptoken=2",
  });
  const result = JSON.parse(
    (await teamsCall(connection, "teams_read_chat", { chatId: "c" })).text,
  );
  expect(result.items[0].body.content.length).toBe(4000);
  expect(result.items[0].body.truncated).toBe(true);
  expect(result.nextPageUrl).toContain("skiptoken");
  fake({ error: { code: "Forbidden" } }, 403);
  expect((await teamsCall(connection, "teams_list_teams", {})).text).toContain(
    "administrador",
  );
});
test("Reviewed catalogue separates all new reads and writes", async () => {
  const entry = catalogueEntry("microsoft-teams")!;
  expect((await listTools()).map((t) => t.name).sort()).toEqual(
    [...(entry.readTools ?? []), ...entry.writeTools].sort(),
  );
  expect(entry.writeTools).toContain("teams_send_chat_message");
  const google = catalogueEntry("google-workspace")!;
  expect(google.writeTools).toContain("calendar_create_event");
  expect(google.writeTools).toContain("calendar_update_event");
  expect(
    google.auth.kind === "user-oauth" &&
      google.auth.scopes.includes("https://www.googleapis.com/auth/gmail.send"),
  ).toBe(false);
});
