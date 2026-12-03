import { expect, test } from "bun:test";
import { evaluationModel, type TaskState } from "../src/openduet/multiagent/contracts";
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

test("a long script retains all criteria on its bounded Vertex verdict retry", async () => {
  const task: TaskState = { ...taskWith("Recorded frame and plan"), role: "guionista" };
  const script = { ...outcome, text: "Siete tomas. ".repeat(680) };
  const efforts: string[] = [];
  const evaluate = createEvaluator(async (model, effort, body) => {
    expect(model).toBe(evaluationModel(task).model);
    const input = JSON.parse(String(body.input));
    expect(input.acceptance).toEqual(task.acceptance);
    expect(input.outcome.text).toBe(script.text);
    if (model.startsWith("gemini-")) {
      efforts.push(effort);
      expect(body.max_output_tokens).toBe(8192);
      if (effort === "medium") throw new Error("Vertex model response was incomplete (MAX_TOKENS).");
    }
    return verdict(true);
  }, "owner", "bot");
  expect((await evaluate(task, script, signal)).accepted).toBe(true);
  if (evaluationModel(task).model.startsWith("gemini-"))
    expect(efforts).toEqual(["medium", "low"]);
});

test("many saved results fit a smaller evaluator request and retain exact page recovery", async () => {
  const full = "x".repeat(48_000) + "dato verificable";
  const task = taskWith(full);
  const checkpoint = task.checkpoint!;
  const original = checkpoint.calls[0]!;
  checkpoint.calls = Array.from({ length: 15 }, (_, index) => ({
    ...original,
    id: `receipt-${index}`,
  }));
  let step = 0;
  const evaluate = createEvaluator(async (_model, _effort, body) => {
    if (step++ === 0) {
      const input = JSON.parse(String(body.input));
      expect(input.observedToolResults).toHaveLength(15);
      expect(input.observedToolResults[0].result.length).toBeLessThan(6000);
      expect(input.observedToolResults[0].partial.result.totalCharacters).toBe(full.length);
      expect(body.tools).toEqual([expect.objectContaining({ name: "read_observation" })]);
      return read("exact-page", { callId: "receipt-0", field: "result", offset: 48_000 });
    }
    const history = body.input as { output?: string }[];
    expect(JSON.parse(history.at(-1)!.output!).text).toBe("dato verificable");
    return verdict(true);
  }, "owner", "bot");
  expect((await evaluate(task, outcome, signal)).accepted).toBe(true);
  expect(step).toBe(2);
  expect(checkpoint.calls.every((call) => call.result === full)).toBe(true);
});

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

test("a batch of evidence reads retains every call id, output and the saved checkpoint", async () => {
  const task = taskWith("x".repeat(9000));
  const original = structuredClone(task);
  let steps = 0;
  const evaluate = createEvaluator(async (_model, _effort, body) => {
    if (!steps++) return { output: ["first", "second"].flatMap((id, index) =>
      read(id, { callId: "shell1", field: "result", offset: 7000 + index, limit: 1 }).output ?? []) };
    const results = (body.input as { type?: string; call_id?: string; output?: string }[])
      .filter(p => p.type === "function_call_output");
    expect(results.map(r => r.call_id)).toEqual(["first", "second"]);
    expect(results.map(r => JSON.parse(r.output!).text)).toEqual(["x", "x"]);
    return verdict(true);
  }, "owner", "bot");
  expect((await evaluate(task, outcome, signal)).accepted).toBe(true);
  expect(task).toEqual(original);
});

test("research output exhaustion evaluates the original statements separately using only stored evidence", async () => {
  const task = taskWith(JSON.stringify({ researchEvidence: {
    version: 1, queries: ["fixture"], grounding: [], supports: [], pages: [],
  } }));
  task.role = "researcher";
  task.checkpoint!.calls[0].name = "vertex_grounded_research";
  const original = structuredClone(task);
  const judged: string[] = [];
  let attempts = 0;
  const evaluate = createEvaluator(async (_model, _effort, body) => {
    if (!attempts++) throw new Error("MAX_TOKENS");
    const focus = JSON.parse(String(body.input)).focus as { text: string }[];
    judged.push(...focus.map(unit => unit.text));
    const missing = focus.find(unit => unit.text === "Afirmación pendiente.");
    return { output: [{ type: "message", content: [{ type: "output_text",
      text: JSON.stringify({ accepted: !missing, feedback: "Dictamen del criterio",
        pendingStatements: missing ? [missing.text] : [] }) }] }] };
  }, "owner", "bot");
  const review = await evaluate(task, { ...outcome, text: "Afirmación pendiente. Otro punto." }, signal);
  expect(judged).toEqual([task.objective, ...task.acceptance, "Afirmación pendiente.", "Otro punto."]);
  expect(review.accepted).toBe(false);
  expect(review.pendingClaims?.map(claim => claim.statement)).toEqual(["Afirmación pendiente."]);
  expect(task).toEqual(original);
});

test("research keeps unique official passages and reaches a verdict before accumulated tool history exceeds admission", async () => {
  const directUrl = "https://openai.com/example";
  const page = {
    requestedUrl: directUrl, directUrl, status: "read", retrievedAt: "2026-11-30T02:00:00Z",
    passages: [{ text: "La publicación registra el dato original." }],
  };
  const receipt = JSON.stringify({
    researchEvidence: { version: 1, queries: ["fixture"], grounding: [], supports: [],
      pages: [page, { ...page, requestedUrl: "https://vertexaisearch.cloud.google.com/example" }] },
    providerTranscript: "texto redundante ".repeat(36000),
  });
  const task = taskWith(receipt);
  task.role = "researcher";
  task.checkpoint!.calls[0]!.name = "vertex_grounded_research";
  const original = structuredClone(task);
  let turns = 0;
  const review = createEvaluator(async (_model, _effort, body) => {
    const supplied = JSON.parse(String(body.input));
    const observed = JSON.parse(supplied.observedToolResults[0].result);
    expect(observed.pages.map((entry: { directUrl: string }) => entry.directUrl)).toEqual([directUrl]);
    expect(observed.pages[0]).toMatchObject({ passageCount: 1, passages: page.passages });
    if (turns++ === 0) {
      expect(body.tools).toBeDefined();
      return { output: [{
        type: "reasoning", encrypted_content: "signed-provider-state:" + "large ".repeat(200000),
      }, ...read("review-range", { callId: "shell1", field: "result", offset: 0, limit: 500 }).output!] };
    }
    expect(body.tools).toBeUndefined();
    expect(supplied.recoveredSavedObservations[0]).toMatchObject({
      ok: true, callId: "shell1", range: { offset: 0, nextOffset: 500 },
    });
    return { output: [{ type: "message", content: [{
      type: "output_text", text: JSON.stringify({ accepted: true, feedback: "Resultado", pendingStatements: [] }),
    }] }] };
  }, "owner", "bot");
  expect((await review(task, outcome, signal)).accepted).toBe(true);
  expect(turns).toBe(2);
  expect(task).toEqual(original);
});
