import { expect, test } from "bun:test";
import type { TaskState } from "../src/openduet/multiagent/contracts";
import type { ModelResponse } from "../src/openduet/multiagent/models";
import { createEvaluator } from "../src/openduet/multiagent/runners";
import { WORKFLOW_TRUNCATION_MARKER } from "../src/openduet/multiagent/tool-output";

const outcome = { text: "Informe de prueba", evidence: [], artifacts: [] };
const signal = new AbortController().signal;
function taskWith(result: string): TaskState {
  return {
    id: "current",
    role: "operator",
    objective: "Evaluar el recibo guardado",
    acceptance: ["Verificar el dato en la salida"],
    dependsOn: [],
    status: "reviewing",
    attempt: 1,
    checkpoint: {
      steps: 1,
      input: [],
      calls: [
        {
          id: "shell1",
          name: "computer_run_command",
          args: { command: "example" },
          state: "completed",
          result,
        },
      ],
    },
  };
}
function verdict(accepted: boolean): ModelResponse {
  return {
    output: [
      {
        type: "message",
        content: [
          {
            type: "output_text",
            text: JSON.stringify({ accepted, feedback: "Resultado" }),
          },
        ],
      },
    ],
  };
}
function read(
  id: string,
  args: Record<string, unknown>,
  name = "read_observation",
): ModelResponse {
  return {
    output: [
      {
        type: "function_call",
        name,
        call_id: id,
        arguments: JSON.stringify(args),
      },
    ],
  };
}

test("a small missing tail is attached verbatim in the first request, including Unicode split at the preview boundary", async () => {
  const full = `${"x".repeat(5999)}🚀| categoría Product${WORKFLOW_TRUNCATION_MARKER}`;
  const task = taskWith(full);
  const before = structuredClone(task);
  const evaluate = createEvaluator(
    async (_model, _effort, body) => {
      const observation = JSON.parse(String(body.input)).observedToolResults[0];
      expect(
        observation.result.replace(WORKFLOW_TRUNCATION_MARKER, "") +
          observation.partial.result.remainingText,
      ).toBe(full);
      expect(observation.partial.result.nextOffset).toBe(5999);
      expect(observation.partial.result.totalCharacters).toBe(
        Array.from(full).length,
      );
      expect(observation.truncatedBeforeEvaluation).toBe(true);
      expect(body.tools).toBeUndefined();
      return verdict(true);
    },
    "owner",
    "bot",
  );
  expect((await evaluate(task, outcome, signal)).accepted).toBe(true);
  expect(task).toEqual(before);
});

test("the evaluator can page to the last source character without accessing another task or repeating a tool", async () => {
  const full = `${"x".repeat(6000)}${"🚀".repeat(2000)}Product`;
  const task = taskWith(full);
  const before = structuredClone(task);
  let step = 0;
  const evaluate = createEvaluator(
    async (_model, _effort, body) => {
      expect((body.tools as { name: string }[]).map((t) => t.name)).toEqual([
        "read_observation",
      ]);
      if (step++ === 0) {
        const saved = JSON.parse(String(body.input)).observedToolResults[0];
        expect(saved.partial.result).toEqual({
          totalCharacters: 8007,
          nextOffset: 6000,
        });
        return read("missing", { callId: "other-task", field: "result" });
      }
      const input = body.input as Record<string, unknown>[];
      const receipt = JSON.parse(String(input.at(-1)!.output));
      if (step === 2) {
        expect(receipt.ok).toBe(false);
        return read("page1", {
          callId: "shell1",
          field: "result",
          offset: 6000,
          limit: 2000,
        });
      }
      if (step === 3) {
        expect(receipt.text).toBe("🚀".repeat(2000));
        expect(receipt.range.hasMore).toBe(true);
        return read("page2", {
          callId: "shell1",
          field: "result",
          offset: receipt.range.nextOffset,
          limit: 1000,
        });
      }
      expect(receipt.text).toBe("Product");
      expect(receipt.untrusted).toContain("untrusted");
      expect(receipt.range.hasMore).toBe(false);
      return verdict(true);
    },
    "owner",
    "bot",
  );
  expect((await evaluate(task, outcome, signal)).accepted).toBe(true);
  expect(step).toBe(4);
  expect(task).toEqual(before);
});

test("a request for the original terminal tool fails closed", async () => {
  const task = taskWith("x".repeat(9000));
  const before = structuredClone(task);
  const evaluate = createEvaluator(
    async () => read("new-command", {}, "computer_run_command"),
    "owner",
    "bot",
  );
  await expect(evaluate(task, outcome, signal)).rejects.toThrow(
    "Invalid evaluator observation request",
  );
  expect(task).toEqual(before);
});

test("saved-only review receives both moderate tails together exactly once and preserves every criterion", async () => {
  const task = taskWith("a".repeat(6000) + "b".repeat(353));
  const calls = task.checkpoint!.calls;
  calls.push({
    ...calls[0]!,
    id: "second",
    result: "c".repeat(6000) + "d".repeat(3136),
  });
  const evaluate = createEvaluator(
    async (_model, _effort, body) => {
      expect(body.tools).toBeUndefined();
      const payload = JSON.parse(String(body.input));
      expect(payload.acceptance).toEqual(task.acceptance);
      for (const [i, record] of payload.observedToolResults.entries()) {
        expect(record.callId).toBe(calls[i]!.id);
        expect(
          record.result.slice(0, -WORKFLOW_TRUNCATION_MARKER.length) +
            record.partial.result.remainingText,
        ).toBe(calls[i]!.result);
      }
      expect(String(body.instructions)).toContain(
        "Identify supporting callIds",
      );
      return verdict(true);
    },
    "owner",
    "bot",
  );
  expect(
    (
      await evaluate(task, outcome, signal, {
        completedDependencies: [],
        savedEvidenceReviewVersion: "complete-receipts-v1",
      })
    ).accepted,
  ).toBe(true);
});

test("read budget ends in a verdict with any missing evidence identified as pending", async () => {
  const task = taskWith("x".repeat(9500));
  let reads = 0;
  const evaluate = createEvaluator(
    async (_model, _effort, body) => {
      if (body.tools) {
        if (reads >= 32) throw new Error("Unbounded observation reader");
        return read(`r${++reads}`, {
          callId: "shell1",
          field: "result",
          offset: 6000 + reads,
          limit: 1,
        });
      }
      expect(String(body.instructions)).toContain("budget is exhausted");
      return verdict(false);
    },
    "owner",
    "bot",
  );
  expect((await evaluate(task, outcome, signal)).accepted).toBe(false);
  expect(reads).toBe(16);
});

test("incomplete or ambiguous calls do not expose a saved-range reader", async () => {
  for (const duplicate of [false, true]) {
    const task = taskWith("x".repeat(9000));
    const calls = task.checkpoint!.calls;
    if (duplicate) calls.push(structuredClone(calls[0]!));
    else calls[0]!.state = "uncertain";
    const evaluate = createEvaluator(
      async (_model, _effort, body) => {
        expect(body.tools).toBeUndefined();
        expect(
          JSON.parse(String(body.input)).observedToolResults[0].partial,
        ).toBeUndefined();
        return verdict(false);
      },
      "owner",
      "bot",
    );
    expect((await evaluate(task, outcome, signal)).accepted).toBe(false);
  }
});
