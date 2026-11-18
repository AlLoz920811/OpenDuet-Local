import { expect, test } from "bun:test";
import { projectSpecialistToolInput } from "../src/openduet/multiagent/context";
import type { Checkpoint } from "../src/openduet/multiagent/contracts";
import { createObservationTool } from "../src/openduet/multiagent/observation";

function record(
  cp: Checkpoint,
  id: string,
  name: string,
  args: Record<string, unknown>,
  value: unknown,
) {
  const result = JSON.stringify(value);
  cp.calls.push({ id, name, args, state: "completed", result });
  cp.input.push(
    {
      type: "function_call",
      call_id: id,
      name,
      arguments: JSON.stringify(args),
    },
    { type: "function_call_output", call_id: id, output: result },
  );
}

function fixture(kind: "document" | "proposal", length: number, id = "source") {
  const cp: Checkpoint = { steps: 22, calls: [], input: [] };
  const body = Array.from(
    "Árbol 🌳 scope and exact local scene. ".repeat(length),
  )
    .slice(0, length)
    .join("");
  const path = `PROJECTS/synthetic/${id}.${kind === "document" ? "md" : "py"}`;
  if (kind === "document")
    record(
      cp,
      id,
      "computer_read_file",
      { path },
      {
        ok: true,
        path,
        text: body,
        truncated: false,
      },
    );
  else
    record(
      cp,
      id,
      "computer_write_file",
      { path, contents: body },
      {
        ok: false,
        refused: true,
        reason: "Review this exact file before any corrected write.",
      },
    );
  return {
    cp,
    id,
    field: kind === "document" ? "result" : "arguments",
  } as const;
}

function rawSource(cp: Checkpoint, id: string, field: string) {
  const source = cp.calls.find((call) => call.id === id)!;
  return field === "arguments" ? JSON.stringify(source.args) : source.result!;
}

async function range(
  cp: Checkpoint,
  source: string,
  field: string,
  offset: number,
  limit = 2000,
) {
  const args = { callId: source, field, offset, limit };
  const id = `range-${cp.calls.length}`;
  const value = await createObservationTool(() => cp).execute(args, {
    toolCallId: id,
    signal: new AbortController().signal,
  });
  record(cp, id, "read_observation", args, value);
  return id;
}

async function allRanges(cp: Checkpoint, source: string, field: string) {
  const length = Array.from(rawSource(cp, source, field)).length;
  for (let offset = 0; offset < length; offset += 2000)
    await range(cp, source, field, offset);
}

function observedRanges(cp: Checkpoint, source: string) {
  return projectSpecialistToolInput(cp)
    .filter((item) => item.type === "function_call_output")
    .map((item) => JSON.parse(String(item.output)))
    .filter((value) => value.callId === source && value.range);
}

function projectedSource(cp: Checkpoint, id: string, field: string) {
  const type = field === "arguments" ? "function_call" : "function_call_output";
  const item = projectSpecialistToolInput(cp).find(
    (value) => value.type === type && value.call_id === id,
  );
  return item?.[field === "arguments" ? "arguments" : "output"];
}

test("active recovery retains an entire 9199-character proposed script and 4419-character handoff across multiple calls", async () => {
  for (const [kind, length] of [
    ["proposal", 9199],
    ["document", 4419],
  ] as const) {
    const f = fixture(kind, length);
    await allRanges(f.cp, f.id, f.field);
    record(f.cp, "next-action", "load_tools", { names: [] }, { loaded: [] });
    const before = structuredClone(f.cp);
    const raw = rawSource(f.cp, f.id, f.field);
    expect(projectedSource(f.cp, f.id, f.field)).toBe(raw);
    expect(
      observedRanges(f.cp, f.id).some((value) => value.contextProjection),
    ).toBe(true);
    expect(f.cp).toEqual(before);
  }
});

test("repeated first-page recovery and overlapping 0–1200 reads stay coherent and bounded", async () => {
  const f = fixture("proposal", 9199);
  await allRanges(f.cp, f.id, f.field);
  for (let attempt = 0; attempt < 20; attempt++)
    await range(f.cp, f.id, f.field, 0, 1200);
  record(f.cp, "next-action", "load_tools", { names: [] }, { loaded: [] });
  const before = structuredClone(f.cp);
  const raw = rawSource(f.cp, f.id, f.field);
  const ranges = observedRanges(f.cp, f.id);
  const retained = ranges.filter((value) => !value.contextProjection);
  expect(projectedSource(f.cp, f.id, f.field)).toBe(raw);
  expect(
    retained.reduce((total, value) => total + Array.from(value.text).length, 0),
  ).toBeLessThanOrEqual(12000);
  expect(
    retained.filter(
      (value) => value.range.offset === 0 && value.range.limit === 1200,
    ),
  ).toHaveLength(0);
  expect(f.cp).toEqual(before);
});

test("changing the active source releases older ordinary recovery while protected observations and the latest output remain intact", async () => {
  const first = fixture("proposal", 9199, "first");
  await allRanges(first.cp, first.id, first.field);
  const second = fixture("document", 4419, "second");
  first.cp.calls.push(...second.cp.calls);
  first.cp.input.push(...second.cp.input);
  await allRanges(first.cp, second.id, second.field);
  record(
    first.cp,
    "cost-receipt",
    "provider_status",
    {},
    {
      job_id: "saved-job",
      credits: 10.5,
      receipt: "Never erase this record. ".repeat(200),
    },
  );
  const original = structuredClone(first.cp);
  const projected = projectSpecialistToolInput(first.cp);
  const raw = rawSource(first.cp, second.id, second.field);
  expect(projectedSource(first.cp, second.id, second.field)).toBe(raw);
  expect(
    observedRanges(first.cp, first.id).some((value) => value.contextProjection),
  ).toBe(true);
  expect(projected.at(-1)).toEqual(original.input.at(-1));
  expect(first.cp).toEqual(original);
});

test("large sources retain no more than 12000 Unicode characters of historical recovery and keep exact references for older pages", async () => {
  const f = fixture("proposal", 22000);
  await allRanges(f.cp, f.id, f.field);
  record(f.cp, "next-action", "load_tools", { names: [] }, { loaded: [] });
  const before = structuredClone(f.cp);
  const ranges = observedRanges(f.cp, f.id);
  const retained = ranges.filter((value) => !value.contextProjection);
  expect(
    retained.reduce((total, value) => total + Array.from(value.text).length, 0),
  ).toBeLessThanOrEqual(12000);
  expect(
    retained.reduce((total, value) => total + Array.from(value.text).length, 0),
  ).toBeGreaterThan(8000);
  expect(ranges.some((value) => value.contextProjection)).toBe(true);
  for (const value of ranges.filter((value) => value.contextProjection)) {
    expect(value.contextProjection.recovery.callId).toBe(f.id);
    expect(value.contextProjection.recovery.field).toBe(f.field);
  }
  expect(f.cp).toEqual(before);
});

test("a malformed, ambiguous or unsettled newest recovery cannot evict the verified active source", async () => {
  for (const fault of [
    "arguments",
    "output",
    "duplicate",
    "pending",
  ] as const) {
    const first = fixture("proposal", 9199, "verified");
    await allRanges(first.cp, first.id, first.field);
    const other = fixture("document", 4419, "other");
    first.cp.calls.push(...other.cp.calls);
    first.cp.input.push(...other.cp.input);
    const id = await range(first.cp, other.id, other.field, 0);
    const call = first.cp.calls.find((item) => item.id === id)!;
    const invocation = first.cp.input.find(
      (item) => item.type === "function_call" && item.call_id === id,
    )!;
    const output = first.cp.input.find(
      (item) => item.type === "function_call_output" && item.call_id === id,
    )!;
    if (fault === "arguments")
      invocation.arguments = JSON.stringify({ ...call.args, offset: 99 });
    if (fault === "output") output.output = "A result unrelated to the ledger";
    if (fault === "duplicate") first.cp.calls.push({ ...call });
    if (fault === "pending") call.state = "pending";
    record(first.cp, "next", "load_tools", { names: [] }, { loaded: [] });
    const before = structuredClone(first.cp);
    const raw = rawSource(first.cp, first.id, first.field);
    expect(projectedSource(first.cp, first.id, first.field)).toBe(raw);
    expect(first.cp).toEqual(before);
  }
});

test("a verified overwrite retires the prior proposal while preserving refusal evidence, and explicit recovery reactivates it", async () => {
  const f = fixture("proposal", 9199);
  await range(f.cp, f.id, f.field, 0);
  const originalSource = rawSource(f.cp, f.id, f.field);
  expect(projectedSource(f.cp, f.id, f.field)).toBe(originalSource);
  const args = {
    path: f.cp.calls[0]!.args.path,
    contents: "New exact content 🌳",
    append: false,
  };
  record(f.cp, "verified-overwrite", "computer_write_file", args, {
    ok: true,
    path: args.path,
    bytes: new TextEncoder().encode(args.contents).length,
    appended: false,
  });
  const original = structuredClone(f.cp);
  expect(projectedSource(f.cp, f.id, f.field)).not.toBe(originalSource);
  expect(
    projectSpecialistToolInput(f.cp).find(
      (item) => item.type === "function_call_output" && item.call_id === f.id,
    )?.output,
  ).toBe(f.cp.calls[0]!.result);
  expect(f.cp).toEqual(original);
  await range(f.cp, f.id, f.field, 0);
  const afterRecovery = structuredClone(f.cp);
  expect(projectedSource(f.cp, f.id, f.field)).toBe(originalSource);
  expect(f.cp).toEqual(afterRecovery);
});

test("a refusal, append, other path, wrong bytes, mismatched transcript or ambiguous overwrite never retires the current canonical proposal", async () => {
  for (const fault of [
    "refused",
    "append",
    "other-path",
    "wrong-bytes",
    "wrong-receipt-path",
    "duplicate",
    "arguments",
    "output",
    "waiting",
  ] as const) {
    const f = fixture("proposal", 9199);
    await range(f.cp, f.id, f.field, 0);
    const args = {
      path:
        fault === "other-path"
          ? "PROJECTS/synthetic/other.py"
          : f.cp.calls[0]!.args.path,
      contents: "New exact content 🌳",
      append: fault === "append",
    };
    record(
      f.cp,
      "later-write",
      "computer_write_file",
      args,
      fault === "refused"
        ? {
            ok: false,
            refused: true,
            reason: "No write was authorized.",
          }
        : {
            ok: true,
            path:
              fault === "wrong-receipt-path"
                ? "PROJECTS/another/file.py"
                : args.path,
            bytes:
              new TextEncoder().encode(args.contents).length +
              (fault === "wrong-bytes" ? 1 : 0),
            appended: args.append,
          },
    );
    const call = f.cp.calls.at(-1)!;
    if (fault === "duplicate") f.cp.calls.push({ ...call });
    if (fault === "arguments")
      f.cp.input.at(-2)!.arguments = JSON.stringify({
        ...args,
        contents: "Unverified provider args",
      });
    if (fault === "output")
      f.cp.input.at(-1)!.output = JSON.stringify({ ok: true, bytes: 0 });
    if (fault === "waiting") call.state = "waiting";
    const before = structuredClone(f.cp);
    expect(projectedSource(f.cp, f.id, f.field)).toBe(
      rawSource(f.cp, f.id, f.field),
    );
    expect(f.cp).toEqual(before);
  }
});

test("an engine-verified correction boundary releases only the earlier working recovery cache and explicit recovery can reactivate it", async () => {
  for (const [kind, length] of [
    ["proposal", 9199],
    ["document", 15000],
  ] as const) {
    const f = fixture(kind, length);
    await allRanges(f.cp, f.id, f.field);
    const boundary = f.cp.input.length;
    f.cp.input.push({
      role: "user",
      content: JSON.stringify({
        source: "orchestrator_resume",
        instructions: "Use the current file and preserve approvals.",
      }),
    });
    const before = structuredClone(f.cp);
    const baseline = projectSpecialistToolInput(f.cp);
    // A source-looking message alone is not authentication.
    expect(projectSpecialistToolInput(f.cp)).toEqual(baseline);
    const projected = projectSpecialistToolInput(f.cp, {
      recoveryAfterInputIndex: boundary,
    });
    const pages = projected
      .filter(
        (i) =>
          i.type === "function_call_output" &&
          String(i.call_id).startsWith("range-"),
      )
      .map((i) => JSON.parse(String(i.output)));
    expect(pages.every((page) => !page.text || page.text.length <= 1000)).toBe(
      true,
    );
    expect(projected[boundary]).toEqual(before.input[boundary]);
    expect(f.cp).toEqual(before);
    expect(
      projectSpecialistToolInput(f.cp, { recoveryAfterInputIndex: 0 }),
    ).toEqual(baseline);
    expect(
      projectSpecialistToolInput(f.cp, { recoveryAfterInputIndex: Number.NaN }),
    ).toEqual(baseline);
    const renewed = await range(f.cp, f.id, f.field, 0);
    const active = projectSpecialistToolInput(f.cp, {
      recoveryAfterInputIndex: boundary,
    });
    if (kind === "proposal") {
      const source = active.find(
        (i) => i.type === "function_call" && i.call_id === f.id,
      );
      expect(source?.arguments).toBe(JSON.stringify(f.cp.calls[0]!.args));
    } else {
      const page = active.find(
        (i) => i.type === "function_call_output" && i.call_id === renewed,
      );
      expect(JSON.parse(String(page?.output)).text.length).toBeGreaterThan(
        1000,
      );
    }
    expect(f.cp.calls.slice(0, before.calls.length)).toEqual(before.calls);
  }
});

test("a saved pending reader invoked before correction cannot reactivate cache when its result arrives afterwards", async () => {
  const f = fixture("document", 15000);
  await range(f.cp, f.id, f.field, 0);
  const args = { callId: f.id, field: f.field, offset: 2000, limit: 2000 };
  f.cp.calls.push({
    id: "pending-reader",
    name: "read_observation",
    args,
    state: "pending",
  });
  f.cp.input.push({
    type: "function_call",
    call_id: "pending-reader",
    name: "read_observation",
    arguments: JSON.stringify(args),
  });
  const boundary = f.cp.input.length;
  f.cp.input.push({
    role: "user",
    content: "Verified operator correction supplied by the engine",
  });
  const reader = createObservationTool(() => f.cp);
  const value = await reader.execute(args, {
    toolCallId: "pending-reader",
    signal: new AbortController().signal,
  });
  const call = f.cp.calls.at(-1)!;
  call.state = "completed";
  call.result = JSON.stringify(value);
  f.cp.input.push({
    type: "function_call_output",
    call_id: call.id,
    output: call.result,
  });
  const before = structuredClone(f.cp);
  const projected = projectSpecialistToolInput(f.cp, {
    recoveryAfterInputIndex: boundary,
  });
  const output = projected.find(
    (i) => i.type === "function_call_output" && i.call_id === "pending-reader",
  );
  expect(JSON.parse(String(output?.output)).text).toBe("");
  expect(
    JSON.parse(String(output?.output)).contextProjection.recovery.callId,
  ).toBe(f.id);
  expect(f.cp).toEqual(before);
});
