import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  CONTEXT_PROJECTION_GUIDANCE,
  projectSpecialistToolInput,
} from "../src/openduet/multiagent/context";
import type {
  Checkpoint,
  TaskState,
} from "../src/openduet/multiagent/contracts";
import { createObservationTool } from "../src/openduet/multiagent/observation";
import { createAgentRunner } from "../src/openduet/multiagent/runners";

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
const path = "PROJECTS/example/script.py";
const guide = {
  paths: ["PROJECTS/example"],
  revision: "a".repeat(64),
  guidance:
    "Review this exact file before writing; this does not grant access.",
  files: [
    {
      path: "AGENTS.md",
      text: "Preserve authorization and scopes. ".repeat(300),
    },
  ],
};
function fixture() {
  const cp: Checkpoint = { steps: 3, input: [], calls: [] };
  record(
    cp,
    "guide",
    "computer_project_instructions",
    { paths: guide.paths },
    { ok: true, ...guide },
  );
  const args = {
    path,
    contents: "print('Árbol 🌳')\n".repeat(600),
    instructionsRevision: guide.revision,
  };
  const refusal = {
    ok: false,
    refused: true,
    reason: "Review the applicable guides for this file and retry.",
    projectInstructions: { ...guide, paths: [path], revision: "b".repeat(64) },
  };
  record(cp, "proposed", "computer_write_file", args, refusal);
  return { cp, args, refusal };
}

test("a settled rejected proposal is recoverable without claiming a write or weakening its exact file review", () => {
  const { cp, args, refusal } = fixture();
  const original = structuredClone(cp);
  const projected = projectSpecialistToolInput(cp);
  const proposed = JSON.parse(String(projected[2]?.arguments));
  expect({ ...proposed, contents: args.contents }).toEqual(args);
  expect(proposed.contents).toContain(
    "Refused proposed write; NOT an executed or successful write",
  );
  expect(proposed.contents).toContain(
    'read_observation({callId:"proposed",field:"arguments"',
  );
  expect(proposed.contents).toContain(
    createHash("sha256").update(args.contents).digest("hex"),
  );
  const result = JSON.parse(String(projected[3]?.output));
  expect({
    ...result,
    projectInstructions: refusal.projectInstructions,
  }).toEqual(refusal);
  expect(result.projectInstructions.paths).toEqual([path]);
  expect(result.projectInstructions.revision).toBe("b".repeat(64));
  expect(result.projectInstructions.guidance).toBe(guide.guidance);
  expect(result.projectInstructions.files[0].text).toContain('call_id="guide"');
  expect(projected[1]).toEqual(cp.input[1]);
  expect(cp).toEqual(original);
});

test("unsettled, ambiguous or non-refusal writes keep original arguments", () => {
  for (const kind of [
    "waiting",
    "uncertain",
    "pending",
    "args",
    "no-reason",
    "error",
    "wrong-path",
    "duplicate",
  ] as const) {
    const { cp, refusal } = fixture();
    if (["waiting", "uncertain", "pending"].includes(kind))
      cp.calls[1]!.state = kind as "waiting" | "uncertain" | "pending";
    if (kind === "args")
      cp.input[2]!.arguments = JSON.stringify({
        ...cp.calls[1]!.args,
        path: "OTHER/file.py",
      });
    if (kind === "duplicate") cp.calls.push(structuredClone(cp.calls[1]!));
    if (["no-reason", "error", "wrong-path"].includes(kind)) {
      const value = {
        ...refusal,
        ...(kind === "no-reason"
          ? { reason: "" }
          : kind === "error"
            ? { refused: false, error: "Unknown write outcome" }
            : { path: "OTHER/file.py" }),
      };
      cp.calls[1]!.result = JSON.stringify(value);
      cp.input[3]!.output = cp.calls[1]!.result;
    }
    const before = structuredClone(cp);
    expect(projectSpecialistToolInput(cp)[2]).toEqual(cp.input[2]);
    expect(cp).toEqual(before);
  }
});

test("ordinary historical reads below 6000 characters now link to exact saved snapshots and preserve the current result", () => {
  const cp: Checkpoint = { steps: 3, input: [], calls: [] };
  for (const id of ["old", "latest"])
    record(
      cp,
      id,
      "computer_read_file",
      { path: "PROJECTS/example/brief.json" },
      {
        ok: true,
        path: "PROJECTS/example/brief.json",
        text: "Scope and acceptance remain in this observed document. ".repeat(
          60,
        ),
        truncated: false,
      },
    );
  const before = structuredClone(cp);
  const projected = projectSpecialistToolInput(cp);
  const value = JSON.parse(String(projected[1]?.output));
  expect(value.contextProjection.recovery).toEqual({
    tool: "read_observation",
    callId: "old",
    field: "result",
    offset: 0,
    limit: 1000,
  });
  expect(CONTEXT_PROJECTION_GUIDANCE).toContain(
    "Do not infer omitted scope or acceptance",
  );
  expect(projected[3]).toEqual(cp.input[3]);
  expect(JSON.stringify(projected).length).toBeLessThan(
    JSON.stringify(cp.input).length,
  );
  expect(cp).toEqual(before);
});

test("runner recovers only its current durable proposal without calling the write or mutating its source checkpoint", async () => {
  const { cp } = fixture();
  const before = structuredClone(cp);
  const task: TaskState = {
    id: "animador",
    role: "animador",
    objective: "Inspect a rejected proposal",
    acceptance: ["No replay"],
    dependsOn: [],
    status: "running",
    attempt: 1,
    checkpoint: cp,
  };
  let requests = 0,
    executions = 0;
  let saved: Checkpoint | undefined;
  const runner = createAgentRunner({
    ownerId: "test",
    botId: "test",
    research: async () => {
      throw Error("not called");
    },
    tools: async () => [
      {
        definition: {
          name: "computer_write_file",
          description: "Never execute in this test",
          parameters: { type: "object", properties: {} },
        },
        execute: async () => {
          executions++;
          throw Error("No replay allowed");
        },
      },
    ],
    call: async (_model, _effort, body) => {
      expect(
        (body.tools as { name: string }[]).some(
          (t) => t.name === "read_observation",
        ),
      ).toBe(true);
      if (requests++ === 0)
        return {
          output: [
            {
              type: "function_call",
              name: "read_observation",
              call_id: "recover",
              arguments: JSON.stringify({
                callId: "proposed",
                field: "arguments",
                offset: 0,
                limit: 2000,
              }),
            },
          ],
        };
      const recovered = saved!.calls.find((c) => c.id === "recover")!;
      expect(recovered.state).toBe("completed");
      expect(JSON.parse(recovered.result!).text).toBe(
        Array.from(JSON.stringify(cp.calls[1]!.args)).slice(0, 2000).join(""),
      );
      return {
        output: [
          {
            type: "message",
            content: [
              {
                type: "output_text",
                text: JSON.stringify({
                  text: "Read saved proposal only",
                  evidence: [],
                  artifacts: [],
                }),
              },
            ],
          },
        ],
      };
    },
  });
  await runner({
    workflowId: "test-workflow",
    workflowObjective: "No new writes",
    task,
    dependencies: [],
    signal: new AbortController().signal,
    checkpoint: async (value) => {
      saved = structuredClone(value);
    },
  });
  expect(executions).toBe(0);
  expect(requests).toBe(2);
  expect(cp).toEqual(before);
});

test("rolling recovery preserves the active source window and archives it only after another source becomes active", async () => {
  const { cp } = fixture();
  const tool = createObservationTool(() => cp);
  const context = { toolCallId: "test", signal: new AbortController().signal };
  for (const offset of [0, 2000, 4000]) {
    const args = {
      callId: "proposed",
      field: "arguments",
      offset,
      limit: 2000,
    };
    record(
      cp,
      `range-${offset}`,
      "read_observation",
      args,
      await tool.execute(args, context),
    );
  }
  const original = structuredClone(cp);
  const projected = projectSpecialistToolInput(cp);
  expect(projected[2]).toEqual(original.input[2]);
  for (const index of [5, 7])
    expect(
      JSON.parse(String(projected[index]?.output)).contextProjection.recovery
        .callId,
    ).toBe("proposed");
  expect(projected[9]).toEqual(original.input[9]);
  expect(cp).toEqual(original);
  record(
    cp,
    "cost-and-job",
    "provider_status",
    {},
    {
      cost: 10.5,
      job_id: "accepted-job",
      notes: "Observed receipt. ".repeat(300),
    },
  );
  const args = {
    callId: "cost-and-job",
    field: "result",
    offset: 0,
    limit: 2000,
  };
  record(
    cp,
    "protected-range",
    "read_observation",
    args,
    await tool.execute(args, context),
  );
  record(cp, "next", "load_tools", { names: [] }, { loaded: [] });
  const changedSource = projectSpecialistToolInput(cp);
  expect(changedSource[13]).toEqual(cp.input[13]);
  for (const index of [5, 7]) {
    const value = JSON.parse(String(changedSource[index]?.output));
    expect(value.contextProjection.recovery.callId).toBe("proposed");
    expect(value.contextProjection.recovery.field).toBe("arguments");
    expect(value.text.length).toBeLessThan(2000);
  }
});
