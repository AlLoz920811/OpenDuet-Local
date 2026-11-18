import { afterEach, expect, mock, spyOn, test } from "bun:test";
import {
  callTool,
  OUTLOOK_LIST_MESSAGES,
  OUTLOOK_READ_MESSAGE,
  readOutlookArchivePage,
} from "../src/plugins/outlook-rest";

afterEach(() => mock.restore());

test("full mailbox import follows Graph's entire continuation without forwarding credentials elsewhere", async () => {
  const fetchMock = spyOn(globalThis, "fetch");
  const next =
    "https://graph.microsoft.com/v1.0/me/messages?$top=250&$skip=263";
  fetchMock
    .mockImplementationOnce(async (input, options) => {
      const url = new URL(String(input));
      expect(url.pathname).toBe("/v1.0/me/messages");
      expect(url.searchParams.get("$top")).toBe("250");
      expect(new Headers(options?.headers).get("Prefer")).toContain(
        "ImmutableId",
      );
      return Response.json({
        value: [{ id: "first" }],
        "@odata.nextLink": next,
      });
    })
    .mockImplementationOnce(async (input, options) => {
      expect(String(input)).toBe(next);
      expect(options?.redirect).toBe("error");
      return Response.json({ value: [{ id: "last" }] });
    });
  expect(await readOutlookArchivePage("test", null)).toEqual({
    messages: [{ id: "first" }],
    cursor: next,
  });
  expect(await readOutlookArchivePage("test", next)).toEqual({
    messages: [{ id: "last" }],
    cursor: null,
  });
  await expect(
    readOutlookArchivePage("test", "https://example.com/v1.0/me/messages"),
  ).rejects.toThrow("enlace de continuación no válido");
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test("a throttled Outlook page leaves a retry time rather than finishing the archive", async () => {
  spyOn(globalThis, "fetch").mockResolvedValueOnce(
    new Response(null, {
      status: 429,
      headers: { "Retry-After": "8" },
    }),
  );
  const now = Date.now();
  const error = await readOutlookArchivePage("test", null).catch(
    (error) => error,
  );
  expect(error.retryAt.getTime()).toBeGreaterThanOrEqual(now + 8000);
});

test("lists only the connected user's inbox through Microsoft Graph", async () => {
  const fetchMock = spyOn(globalThis, "fetch");
  fetchMock.mockImplementationOnce(async (input, options) => {
    const url = new URL(String(input));
    expect(url.origin).toBe("https://graph.microsoft.com");
    expect(url.pathname).toBe("/v1.0/me/mailFolders/inbox/messages");
    expect(url.searchParams.get("$filter")).toBe(
      "receivedDateTime ge 2026-11-08T12:00:00.000Z and isRead eq false",
    );
    expect(url.searchParams.get("$top")).toBe("3");
    expect(options?.method ?? "GET").toBe("GET");
    expect(options?.redirect).toBe("error");
    return Response.json({
      value: [{ id: "message-id", subject: "Mensaje de prueba" }],
    });
  });
  const result = await callTool({ token: "test" }, OUTLOOK_LIST_MESSAGES, {
    receivedAfter: "2026-11-08T06:00:00-06:00",
    unreadOnly: true,
    maxResults: 3,
  });
  expect(result.isError).toBe(false);
  expect(result.text).toContain('<untrusted_data source="Outlook">');
  expect(result.text).toContain("Mensaje de prueba");
});

test("reads a message as text and blocks write actions and path traversal", async () => {
  const fetchMock = spyOn(globalThis, "fetch");
  const refused = await callTool({ token: "test" }, "outlook_send_message", {});
  const invalid = await callTool({ token: "test" }, OUTLOOK_READ_MESSAGE, {
    messageId: "..",
  });
  expect(refused.isError && invalid.isError).toBe(true);
  expect(fetchMock).not.toHaveBeenCalled();
  fetchMock.mockImplementationOnce(async (input) => {
    expect(new URL(String(input)).pathname).toBe(
      "/v1.0/me/messages/A%2FB%2B%3D",
    );
    return Response.json({
      id: "A/B+=",
      body: { contentType: "text", content: "a".repeat(20_001) },
    });
  });
  const result = await callTool({ token: "test" }, OUTLOOK_READ_MESSAGE, {
    messageId: "A/B+=",
  });
  expect(result.isError).toBe(false);
  expect(result.truncated).toBe(true);
});

test("the viewer receives long plain text without putting it in a tool response", async () => {
  const body = "a".repeat(20_001);
  spyOn(globalThis, "fetch").mockResolvedValueOnce(
    Response.json({
      id: "message",
      body: { contentType: "text", content: body },
    }),
  );
  const result = await callTool(
    { token: "test" },
    OUTLOOK_READ_MESSAGE,
    { messageId: "message" },
    true,
  );
  expect(result.text).toBe("");
  expect(result.outlookMessage).toEqual({ body, bodyTruncated: false });
});
