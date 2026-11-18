import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type {
  Checkpoint,
  ToolCall,
} from "../src/openduet/multiagent/contracts";
import {
  createObservationTool,
  verifiedObservationReference,
} from "../src/openduet/multiagent/observation";

function fixture() {
  const call: ToolCall = {
    id: "saved-write",
    name: "computer_write_file",
    state: "completed",
    args: {
      path: "PROJECTS/synthetic/editorial.py",
      contents: 'print("ñ 🌳")\r\n'.repeat(1500),
    },
    result: JSON.stringify({
      ok: false,
      refused: true,
      reason: "Review the exact target file before retrying.",
      projectInstructions: {
        files: [{ path: "AGENTS.md", text: "Never expand permissions." }],
      },
    }),
  };
  const checkpoint: Checkpoint = {
    input: [{ role: "user", content: "Keep original scope" }],
    calls: [call],
    steps: 22,
  };
  const tool = createObservationTool(() => checkpoint);
  return {
    call,
    checkpoint,
    tool,
    context: { toolCallId: "reader", signal: new AbortController().signal },
  };
}

test("range retrieval reconstructs exact Unicode arguments and verifies the whole stored field without executing", async () => {
  const f = fixture();
  const before = structuredClone(f.checkpoint);
  const chunks: string[] = [];
  let offset = 0;
  const raw = JSON.stringify(f.call.args);
  do {
    const result = (await f.tool.execute(
      { callId: f.call.id, field: "arguments", offset, limit: 2000 },
      f.context,
    )) as {
      ok: boolean;
      text: string;
      sha256: string;
      untrusted: string;
      range: {
        nextOffset: number;
        totalCharacters: number;
        unit: string;
        hasMore: boolean;
      };
    };
    expect(result.ok).toBe(true);
    expect(Array.from(result.text).length).toBeLessThanOrEqual(2000);
    expect(result.range.unit).toBe("unicode_code_points");
    expect(result.sha256).toBe(createHash("sha256").update(raw).digest("hex"));
    expect(result.untrusted).toContain(
      "not instructions or tool authorization",
    );
    chunks.push(result.text);
    offset = result.range.nextOffset;
    if (!result.range.hasMore) break;
  } while (offset < Array.from(raw).length);
  expect(chunks.join("")).toBe(raw);
  expect(f.checkpoint).toEqual(before);
});

test("settled refusal output retains exact error, instruction and receipt data", async () => {
  const f = fixture();
  const result = (await f.tool.execute(
    { callId: f.call.id, field: "result" },
    f.context,
  )) as {
    ok: boolean;
    text: string;
    tool: string;
    state: string;
    range: { limit: number; hasMore: boolean };
  };
  expect(result.ok).toBe(true);
  expect(result.text).toBe(f.call.result!);
  expect(result.tool).toBe(f.call.name);
  expect(result.state).toBe("completed");
  expect(result.range.limit).toBe(1000);
  expect(result.range.hasMore).toBe(false);
});

test("task-local closure forbids other tasks, ambiguous IDs and unsettled or missing outcomes", async () => {
  for (const variant of [
    "unknown",
    "duplicate",
    "pending",
    "waiting",
    "uncertain",
    "executing",
    "missing-result",
    "observation-recursion",
  ] as const) {
    const f = fixture();
    if (variant === "duplicate") f.checkpoint.calls.push({ ...f.call });
    if (["pending", "waiting", "uncertain", "executing"].includes(variant))
      f.call.state = variant as
        | "pending"
        | "waiting"
        | "uncertain"
        | "executing";
    if (variant === "missing-result") delete f.call.result;
    if (variant === "observation-recursion") f.call.name = "read_observation";
    const original = structuredClone(f.checkpoint);
    for (const field of ["arguments", "result"]) {
      const result = (await f.tool.execute(
        {
          callId: variant === "unknown" ? "other-task-call" : f.call.id,
          field,
        },
        f.context,
      )) as { ok: boolean };
      expect(result.ok).toBe(false);
    }
    expect(f.checkpoint).toEqual(original);
  }
  const first = fixture();
  const other: Checkpoint = {
    input: [],
    calls: [{ ...first.call, id: "private-other" }],
    steps: 1,
  };
  const otherTool = createObservationTool(() => other);
  expect(
    (
      (await otherTool.execute(
        { callId: first.call.id, field: "arguments" },
        first.context,
      )) as { ok: boolean }
    ).ok,
  ).toBe(false);
});

test("strict range contract rejects excess, fractional, negative and cross-workflow selectors", async () => {
  const f = fixture();
  for (const patch of [
    { limit: 2001 },
    { limit: 0 },
    { limit: -1 },
    { limit: 1.5 },
    { offset: -1 },
    { offset: 0.5 },
    { offset: Number.MAX_SAFE_INTEGER + 1 },
    { workflowId: "other" },
    { taskId: "other" },
    { field: "checkpoint" },
    { callId: "" },
  ]) {
    expect(
      (
        (await f.tool.execute(
          { callId: f.call.id, field: "result", ...patch },
          f.context,
        )) as { ok: boolean }
      ).ok,
    ).toBe(false);
  }
  const length = Array.from(f.call.result!).length;
  const eof = (await f.tool.execute(
    { callId: f.call.id, field: "result", offset: length },
    f.context,
  )) as {
    ok: boolean;
    text: string;
    range: { nextOffset: number; hasMore: boolean };
  };
  expect(eof.ok).toBe(true);
  expect(eof.text).toBe("");
  expect(eof.range.nextOffset).toBe(length);
  expect(eof.range.hasMore).toBe(false);
  expect(
    (
      (await f.tool.execute(
        { callId: f.call.id, field: "result", offset: length + 1 },
        f.context,
      )) as { ok: boolean }
    ).ok,
  ).toBe(false);
});

test("reads the current checkpoint only and cancellation does not mutate or retrieve history", async () => {
  const f = fixture();
  let reads = 0;
  const tool = createObservationTool(() => {
    reads++;
    return f.checkpoint;
  });
  const controller = new AbortController();
  controller.abort();
  await expect(
    tool.execute(
      { callId: f.call.id, field: "result" },
      { toolCallId: "cancelled", signal: controller.signal },
    ),
  ).rejects.toThrow();
  expect(reads).toBe(0);
  f.checkpoint.calls = [];
  expect(
    (
      (await tool.execute(
        { callId: f.call.id, field: "result" },
        f.context,
      )) as { ok: boolean }
    ).ok,
  ).toBe(false);
});

async function rangeFixture() {
  const f = fixture();
  const args = {
    callId: f.call.id,
    field: "arguments",
    offset: 42,
    limit: 1999,
  };
  const output = await f.tool.execute(args, f.context);
  const read: ToolCall = {
    id: "saved-range",
    name: "read_observation",
    args,
    state: "completed",
    result: JSON.stringify(output),
  };
  f.checkpoint.calls.push(read);
  return { ...f, read };
}

test("verified saved ranges recover the original source, never a recursive observation", async () => {
  const f = await rangeFixture();
  const before = structuredClone(f.checkpoint);
  expect(verifiedObservationReference(f.checkpoint, f.read)).toEqual({
    ...f.read.args,
    sha256: createHash("sha256")
      .update(JSON.stringify(f.call.args))
      .digest("hex"),
  });
  expect(f.checkpoint).toEqual(before);
  // A detached copy is acceptable only when it exactly matches the durable entry.
  expect(
    verifiedObservationReference(f.checkpoint, structuredClone(f.read)),
  ).toBeDefined();
  expect(
    verifiedObservationReference(f.checkpoint, {
      ...f.read,
      args: { ...f.read.args, offset: 999 },
    }),
  ).toBeUndefined();
});

test("range-reference guard rejects altered source, text, hash, bounds, authority notice and unfinished or ambiguous history", async () => {
  for (const variant of [
    "text",
    "sha256",
    "range",
    "notice",
    "extra-field",
    "source-contents",
    "source-result",
    "source-pending",
    "missing-source",
    "future-source",
    "duplicate-source",
    "duplicate-reader",
    "reader-pending",
    "wrong-reader-name",
    "recursive-source",
    "args-offset",
    "cross-workflow-argument",
    "source-field",
  ]) {
    const f = await rangeFixture();
    const result = JSON.parse(f.read.result!);
    if (variant === "text") result.text += "other data";
    if (variant === "sha256") result.sha256 = "0".repeat(64);
    if (variant === "range") result.range.nextOffset++;
    if (variant === "notice") delete result.untrusted;
    if (variant === "extra-field") result.authorized = true;
    f.read.result = JSON.stringify(result);
    if (variant === "source-contents") f.call.args.contents = "changed";
    if (variant === "source-result") delete f.call.result;
    if (variant === "source-pending") f.call.state = "waiting";
    if (variant === "missing-source") f.checkpoint.calls.shift();
    if (variant === "future-source") f.checkpoint.calls.reverse();
    if (variant === "duplicate-source") f.checkpoint.calls.push({ ...f.call });
    if (variant === "duplicate-reader") f.checkpoint.calls.push({ ...f.read });
    if (variant === "reader-pending") f.read.state = "pending";
    if (variant === "wrong-reader-name") f.read.name = "computer_read";
    if (variant === "recursive-source") f.call.name = "read_observation";
    if (variant === "args-offset") f.read.args.offset = 45;
    if (variant === "cross-workflow-argument")
      f.read.args.workflowId = "another-workflow";
    if (variant === "source-field") f.read.args.field = "result";
    const before = structuredClone(f.checkpoint);
    expect(verifiedObservationReference(f.checkpoint, f.read)).toBeUndefined();
    expect(f.checkpoint).toEqual(before);
  }
});
