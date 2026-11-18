import { afterEach, expect, test } from "bun:test";
import { parametersFor } from "@openbot/toolkit/granted-tool";
import { z } from "zod";
import {
  currentApprovalContext,
  withApprovalContext,
} from "../src/approvals/types";
import {
  connectorForSpecialist,
  responseToolSchema,
} from "../src/openduet/multiagent/runners";
import { catalogueEntry, classifyTool } from "../src/plugins/catalogue";
import {
  callTool as excel,
  validateExcelArguments,
} from "../src/plugins/excel-live";
import {
  boundedRange,
  callOfficeTool,
  OFFICE_TOOLS,
  OFFICE_WRITE_TOOLS,
} from "../src/plugins/google-office-rest";
import { MAX_RESULT_CHARS } from "../src/plugins/mcp";

test("a nested office write cannot borrow the workflow-start continuation; the exact action can be approved separately", async () => {
  const captured: unknown[] = [];
  const tool = {
    name: "mcp__excel-live__write_range",
    ref: "excel-live/write_range",
    description: "Write",
    parameters: z.object({ value: z.string() }),
    execute: async () => {
      captured.push(currentApprovalContext()?.toolName);
      return "done";
    },
  };
  const execution = {
    toolCallId: "nested-call",
    signal: new AbortController().signal,
  };
  const snapshot = {
    runId: "run",
    threadId: "thread",
    toolCallId: "parent-call",
    toolName: "run_multi_agent_workflow",
    args: {},
    messages: [],
    state: {},
    context: [],
    forwardedProps: {},
  };
  await expect(
    withApprovalContext(snapshot, () =>
      connectorForSpecialist(tool, true, false).execute(
        { value: "fixture" },
        execution,
      ),
    ),
  ).rejects.toThrow("perform_workflow_action");
  expect(captured).toEqual([]);
  await withApprovalContext(
    { ...snapshot, toolName: "perform_workflow_action" },
    () =>
      connectorForSpecialist(tool, false, false).execute(
        { value: "fixture" },
        execution,
      ),
  );
  expect(captured).toEqual(["perform_workflow_action"]);
  await connectorForSpecialist(tool, true, true).execute(
    { value: "read-fixture" },
    execution,
  );
  expect(captured).toHaveLength(2);
});

const original = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = original;
});
const connection = { token: "synthetic" };
test("large native reads remain valid bounded JSON and explicitly incomplete", async () => {
  globalThis.fetch = (async () =>
    Response.json({ body: '"'.repeat(MAX_RESULT_CHARS * 3) })) as typeof fetch;
  const result = await callOfficeTool(connection, "get_document", {
    fileId: "test",
  });
  expect(result.truncated).toBe(true);
  expect(result.text.length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
  expect(JSON.parse(result.text).truncated).toBe(true);
});
test("Slides creation keeps IDs and excludes large template metadata", async () => {
  let requested = "";
  globalThis.fetch = (async (url: unknown) => {
    requested = String(url);
    return Response.json({
      presentationId: "p",
      title: "Prueba",
      revisionId: "r",
    });
  }) as typeof fetch;
  const result = await callOfficeTool(connection, "create_presentation", {
    title: "Prueba",
  });
  expect(new URL(requested).searchParams.get("fields")).toBe(
    "presentationId,title,revisionId",
  );
  expect(JSON.parse(result.text).presentationId).toBe("p");
});
test("Drive comments preserve the approved location, quote and message in the stored body", async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = (async (url: unknown, init: RequestInit) => {
    calls.push({ url: String(url), init });
    return Response.json({
      id: "doco.fixture",
      ...JSON.parse(String(init.body)),
    });
  }) as typeof fetch;
  const args = {
    fileId: "fixture-file",
    location: "Párrafo final",
    quote: "Texto leído",
    content: "Comentario de prueba",
  };
  const result = await callOfficeTool(connection, "create_comment", args);
  expect(result.isError).toBe(false);
  expect(calls).toHaveLength(1);
  expect(calls[0].init.method).toBe("POST");
  expect(new URL(calls[0].url).pathname).toBe(
    "/drive/v3/files/fixture-file/comments",
  );
  const stored = JSON.parse(result.text);
  expect(stored.content).toBe(
    "Párrafo final\nCita: «Texto leído»\n\nComentario de prueba",
  );
  expect(stored.quotedFileContent).toEqual({
    mimeType: "text/plain",
    value: args.quote,
  });
});
test("Drive replies accept dotted comment identifiers", async () => {
  let requested = "";
  globalThis.fetch = (async (url: unknown) => {
    requested = String(url);
    return Response.json({ id: "reply" });
  }) as typeof fetch;
  const result = await callOfficeTool(connection, "reply_comment", {
    fileId: "f",
    commentId: "doco.test_123",
    content: "Respuesta",
  });
  expect(result.isError).toBe(false);
  expect(new URL(requested).pathname).toBe(
    "/drive/v3/files/f/comments/doco.test_123/replies",
  );
});
test("Docs rejects stale/missing revisions before editing and sends the guard", async () => {
  const calls: RequestInit[] = [];
  globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
    calls.push(init);
    return Response.json({ documentId: "test" });
  }) as typeof fetch;
  const args = {
    fileId: "test",
    requests: [{ insertText: { text: "Prueba", location: { index: 1 } } }],
  };
  expect(
    (await callOfficeTool(connection, "batch_update_document", args)).isError,
  ).toBe(true);
  expect(calls).toHaveLength(0);
  expect(
    (
      await callOfficeTool(connection, "batch_update_document", {
        ...args,
        requiredRevisionId: "revision",
      })
    ).isError,
  ).toBe(false);
  expect(JSON.parse(String(calls[0].body)).writeControl).toEqual({
    requiredRevisionId: "revision",
  });
});
const batchCases = [
  {
    name: "batch_update_document",
    host: "docs.googleapis.com",
    requests: [
      {
        insertText: {
          text: "\nPrueba sintética",
          endOfSegmentLocation: { tabId: "tab_test" },
        },
      },
    ],
  },
  {
    name: "batch_update_spreadsheet",
    host: "sheets.googleapis.com",
    requests: [
      {
        updateSheetProperties: {
          properties: { sheetId: 0, hidden: false },
          fields: "hidden",
        },
      },
    ],
  },
  {
    name: "batch_update_presentation",
    host: "slides.googleapis.com",
    requests: [
      {
        createShape: {
          objectId: "test_marker",
          shapeType: "TEXT_BOX",
          elementProperties: { pageObjectId: "test_slide" },
        },
      },
      {
        insertText: {
          objectId: "test_marker",
          text: "Prueba sintética",
          insertionIndex: 0,
        },
      },
    ],
  },
];
test("Google batch payloads survive the granted-tool and strict model schema round trip", async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = (async (url: unknown, init: RequestInit) => {
    calls.push({ url: String(url), init });
    return Response.json({ replies: [] });
  }) as typeof fetch;
  for (const fixture of batchCases) {
    const tool = OFFICE_TOOLS.find((entry) => entry.name === fixture.name)!;
    const parameters = parametersFor(tool.inputSchema);
    const modelSchema = responseToolSchema(z.toJSONSchema(parameters));
    const requestSchema = (
      modelSchema.properties as Record<string, Record<string, unknown>>
    ).requests;
    expect(requestSchema.type).toBe("string");
    expect(requestSchema.items).toBeUndefined();
    const args = {
      fileId: "synthetic_file",
      ...(fixture.name !== "batch_update_spreadsheet"
        ? { requiredRevisionId: "read_revision" }
        : {}),
      requests: JSON.stringify(fixture.requests),
    };
    const modelArgs = z.fromJSONSchema(modelSchema as never).parse(args);
    const parsed = parameters.parse(modelArgs) as Record<string, unknown>;
    const result = await callOfficeTool(connection, fixture.name, parsed);
    expect(result.isError).toBe(false);
    const call = calls.at(-1)!;
    expect(new URL(call.url).hostname).toBe(fixture.host);
    expect(call.init.method).toBe("POST");
    const body = JSON.parse(String(call.init.body));
    expect(body.requests).toEqual(fixture.requests);
    expect(body.writeControl).toEqual(
      fixture.name === "batch_update_spreadsheet"
        ? undefined
        : { requiredRevisionId: "read_revision" },
    );
  }
  expect(calls).toHaveLength(batchCases.length);
});
test("all Google batch adapters still accept legacy request arrays", async () => {
  const bodies: unknown[] = [];
  globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)).requests);
    return Response.json({ replies: [] });
  }) as typeof fetch;
  for (const fixture of batchCases) {
    const result = await callOfficeTool(connection, fixture.name, {
      fileId: "synthetic_file",
      requiredRevisionId: "read_revision",
      requests: fixture.requests,
    });
    expect(result.isError).toBe(false);
    expect(bodies.at(-1)).toEqual(fixture.requests);
  }
  expect(bodies).toHaveLength(batchCases.length);
});
test("Google batch operations may use empty object payloads for provider defaults", async () => {
  const bodies: unknown[] = [];
  globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)).requests);
    return Response.json({ replies: [] });
  }) as typeof fetch;
  for (const fixture of [
    { name: "batch_update_presentation", requests: [{ createSlide: {} }] },
    { name: "batch_update_spreadsheet", requests: [{ addSheet: {} }] },
  ]) {
    for (const requests of [
      fixture.requests,
      JSON.stringify(fixture.requests),
    ]) {
      const result = await callOfficeTool(connection, fixture.name, {
        fileId: "synthetic_file",
        requiredRevisionId: "read_revision",
        requests,
      });
      expect(result.isError).toBe(false);
      expect(bodies.at(-1)).toEqual(fixture.requests);
    }
  }
  expect(bodies).toHaveLength(4);
});
test("malformed, empty and oversized Google batch requests fail before any fetch", async () => {
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return Response.json({ replies: [] });
  }) as typeof fetch;
  const invalidValues = [
    null,
    {},
    [],
    [{}],
    [null],
    [[]],
    ["insertText"],
    [{ insertText: null }],
    [{ insertText: "Prueba" }],
    [{ insertText: [] }],
    [{ insertText: { text: "Prueba" }, deleteContentRange: { range: {} } }],
    Array.from({ length: 101 }, () => ({ insertText: { text: "Prueba" } })),
    [{ insertText: { text: "é".repeat(50000) } }],
  ];
  for (const fixture of batchCases) {
    for (const requests of [
      "not JSON",
      "[{",
      ...invalidValues.flatMap((value) => [value, JSON.stringify(value)]),
      [{ insertText: undefined }],
    ]) {
      const result = await callOfficeTool(connection, fixture.name, {
        fileId: "synthetic_file",
        requiredRevisionId: "read_revision",
        requests,
      });
      expect(result.isError).toBe(true);
      expect(result.text).toContain("requests");
    }
  }
  expect(calls).toBe(0);
});
test("Sheets validates range and matrix before writing", async () => {
  globalThis.fetch = (async () => {
    throw new Error("network must not run");
  }) as typeof fetch;
  expect(() => boundedRange("A:A")).toThrow();
  expect(() => boundedRange("A1:Z10000")).toThrow();
  expect(
    (
      await callOfficeTool(connection, "update_sheet_range", {
        fileId: "test",
        range: "A1",
        values: [[1, 2]],
      })
    ).isError,
  ).toBe(true);
  expect(
    (
      await callOfficeTool(connection, "get_document", {
        fileId: "../../token",
      })
    ).isError,
  ).toBe(true);
});
test("writes are classified as writes", () => {
  const entry = catalogueEntry("google-drive")!;
  for (const name of OFFICE_WRITE_TOOLS)
    expect(classifyTool(entry, name, true)).toBe("write");
});
test("Google permission failures remain visible and writes are not retried", async () => {
  let count = 0;
  globalThis.fetch = (async () => {
    count++;
    return Response.json(
      { error: { message: "Missing scope" } },
      { status: 403 },
    );
  }) as typeof fetch;
  const result = await callOfficeTool(connection, "create_document", {
    title: "Test",
  });
  expect(result.isError).toBe(true);
  expect(result.text).toContain("403");
  expect(count).toBe(1);
});
test("Excel denies another actor and requires a fresh range hash", async () => {
  expect(
    (
      await excel(
        { actorId: "somebody-else", botId: "openduet" },
        "list_open_workbooks",
        {},
      )
    ).isError,
  ).toBe(true);
  expect(() =>
    validateExcelArguments("write_range", {
      workbook: "test.xlsx",
      sheet: "Sheet1",
      range: "A1",
      values: [[1]],
      mode: "values",
    }),
  ).toThrow();
});
test("Excel rejects external formulas and mismatched ranges", () => {
  const args = {
    workbook: "test.xlsx",
    sheet: "Sheet1",
    range: "A1",
    expectedHash: "a".repeat(64),
    mode: "formulas",
  };
  for (const formula of [
    '=WEBSERVICE("https://example.com")',
    '=RTD("prog",,1)',
    "='[book]Sheet1'!A1",
    '=HYPERLINK("file:///secret")',
  ])
    expect(() =>
      validateExcelArguments("write_range", { ...args, values: [[formula]] }),
    ).toThrow();
  expect(() =>
    validateExcelArguments("write_range", {
      ...args,
      values: [["=SUM(A2:A4)"]],
    }),
  ).not.toThrow();
  expect(() =>
    validateExcelArguments("write_range", { ...args, values: [[1, 2]] }),
  ).toThrow();
});
