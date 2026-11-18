import { expect, test } from "bun:test";
import { projectSpecialistToolInput } from "../src/openduet/multiagent/context";
import { APPROVAL_RESUME_CONTEXT } from "../src/openduet/multiagent/context-cycles";
import type {
  Checkpoint,
  TaskState,
} from "../src/openduet/multiagent/contracts";
import { createEvaluator } from "../src/openduet/multiagent/runners";

test("evaluation falls back to durable facts when transcript arguments, receipts or IDs are ambiguous", async () => {
  for (const kind of [
    "args",
    "receipt",
    "duplicate-invocation",
    "duplicate-output",
  ]) {
    const checkpoint = fixture();
    if (kind === "args")
      checkpoint.input[0]!.arguments = JSON.stringify({
        path: "OTHER/path",
        contents: "different",
      });
    if (kind === "receipt") checkpoint.input[1]!.output = "a different receipt";
    if (kind === "duplicate-invocation")
      checkpoint.input.push(structuredClone(checkpoint.input[0]!));
    if (kind === "duplicate-output")
      checkpoint.input.push(structuredClone(checkpoint.input[1]!));
    const original = structuredClone(checkpoint);
    const task: TaskState = {
      id: "animador",
      role: "animador",
      objective: "Verify saved facts",
      acceptance: ["Do not invent executed arguments"],
      dependsOn: [],
      status: "reviewing",
      attempt: 1,
      checkpoint,
    };
    let captured: Record<string, unknown> | undefined;
    const evaluator = createEvaluator(
      async (_model, _effort, body) => {
        captured = body;
        return {
          output: [
            {
              type: "message",
              content: [
                {
                  type: "output_text",
                  text: JSON.stringify({
                    accepted: false,
                    feedback: "Ambiguous saved transcript",
                  }),
                },
              ],
            },
          ],
        };
      },
      "test",
      "test",
    );
    await evaluator(
      task,
      { text: "Test", evidence: [], artifacts: [] },
      new AbortController().signal,
    );
    const observed = JSON.parse(String(captured?.input)).observedToolResults[0];
    expect(observed.args).toEqual(checkpoint.calls[0]!.args);
    expect(observed.result).toBe(checkpoint.calls[0]!.result);
    expect(checkpoint).toEqual(original);
  }
});

function fixture(): Checkpoint {
  const args = {
    path: "PROJECTS/example/script.py",
    contents: "print('synthetic test')\n".repeat(600),
    append: false,
    instructionsRevision: "a".repeat(64),
  };
  const result = JSON.stringify({
    ok: true,
    path: args.path,
    bytes: new TextEncoder().encode(args.contents).length,
    appended: false,
  });
  return {
    steps: 4,
    calls: [
      {
        id: "write-approved",
        name: "computer_write_file",
        args,
        result,
        state: "completed",
        resumedFromApprovalWait: true,
      },
    ],
    input: [
      {
        type: "function_call",
        call_id: "write-approved",
        name: "computer_write_file",
        arguments: JSON.stringify(args),
      },
      {
        type: "function_call_output",
        call_id: "write-approved",
        output: JSON.stringify({
          result,
          workflowContext: APPROVAL_RESUME_CONTEXT,
        }),
      },
    ],
  };
}

test("approved write projection validates the exact gateway wrapper and retains its receipt and raw payload", () => {
  const checkpoint = fixture(),
    original = structuredClone(checkpoint);
  const projected = projectSpecialistToolInput(checkpoint);
  expect(JSON.parse(String(projected[0]?.arguments)).contents).toContain(
    "submittedUtf8Sha256",
  );
  expect(JSON.parse(String(projected[0]?.arguments)).instructionsRevision).toBe(
    "a".repeat(64),
  );
  expect(projected[1]).toEqual(original.input[1]);
  expect(checkpoint).toEqual(original);
  for (const kind of ["flag", "wrapper", "receipt", "pending"]) {
    const invalid = fixture();
    if (kind === "flag") invalid.calls[0]!.resumedFromApprovalWait = false;
    if (kind === "wrapper")
      invalid.input[1]!.output = JSON.stringify({
        result: invalid.calls[0]!.result,
        workflowContext: "unverified approval",
      });
    if (kind === "receipt") invalid.calls[0]!.result = "different receipt";
    if (kind === "pending") invalid.calls[0]!.state = "waiting";
    const before = structuredClone(invalid);
    expect(projectSpecialistToolInput(invalid)).toEqual(invalid.input);
    expect(invalid).toEqual(before);
  }
});

test("Motion evaluation receives audited corrections and projected observations without weakening criteria or claiming success", async () => {
  const checkpoint = fixture();
  const paid =
    'Submitted 1 job.\n- 12345678-1234-4123-8123-123456789012  "Synthetic"';
  const args = {
    params: { model: "synthetic", prompt: "Synthetic", get_cost: false },
  };
  checkpoint.calls.push({
    id: "paid",
    name: "mcp__higgsfield__generate_video",
    state: "completed",
    args,
    result: paid,
  });
  checkpoint.input.push(
    {
      type: "function_call",
      call_id: "paid",
      name: "mcp__higgsfield__generate_video",
      arguments: JSON.stringify(args),
    },
    { type: "function_call_output", call_id: "paid", output: paid },
  );
  const task: TaskState = {
    id: "animador",
    role: "animador",
    objective: "Original generation method",
    acceptance: ["Exact source frames and validated output"],
    dependsOn: [],
    status: "reviewing",
    attempt: 1,
    checkpoint,
  };
  const original = structuredClone(task);
  const corrections = [
    {
      source: "orchestrator_resume" as const,
      workflowId: "workflow",
      taskId: "animador",
      at: "2026-11-12T00:00:00Z",
      inputIndex: 3,
      instructions:
        "Use a deterministic editorial transition; do not generate or pay again.",
      sha256: "b".repeat(64),
    },
  ];
  let captured: Record<string, unknown> | undefined;
  const evaluator = createEvaluator(
    async (_model, _effort, body) => {
      captured = body;
      return {
        status: "completed",
        output: [
          {
            type: "message",
            content: [
              {
                type: "output_text",
                text: JSON.stringify({
                  accepted: false,
                  feedback:
                    "The saved evidence does not verify the final video.",
                }),
              },
            ],
          },
        ],
      };
    },
    "test",
    "test",
  );
  const result = await evaluator(
    task,
    { text: "Unverified success claim", evidence: [], artifacts: [] },
    new AbortController().signal,
    {
      workflowId: "workflow",
      workflowObjective: "Local-only project; no additional payment",
      stage: "evaluating",
      completedDependencies: [],
      operatorCorrections: corrections,
    },
  );
  const evidence = JSON.parse(String(captured?.input));
  expect(evidence.objective).toBe(original.objective);
  expect(evidence.acceptance).toEqual(original.acceptance);
  expect(evidence.workflowEvidence.operatorCorrections).toEqual(corrections);
  expect(evidence.observedToolResults[0].args.contents).toContain(
    "submittedUtf8Sha256",
  );
  expect(evidence.observedToolResults[0].resumedFromApprovalWait).toBe(true);
  expect(evidence.observedToolResults[0].result).toBe(
    original.checkpoint!.input[1]!.output,
  );
  expect(evidence.observedToolResults[1].result).toBe(paid);
  expect(String(captured?.instructions)).toContain(
    "Reject unsupported results even after a correction",
  );
  expect(result.accepted).toBe(false);
  expect(task).toEqual(original);
});
