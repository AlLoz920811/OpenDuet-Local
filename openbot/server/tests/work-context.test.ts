import { expect, test } from "bun:test";
import type {
  Checkpoint,
  TaskState,
} from "../src/openduet/multiagent/contracts";
import { createObservationTool } from "../src/openduet/multiagent/observation";
import { createAgentRunner } from "../src/openduet/multiagent/runners";
import { projectWorkContext } from "../src/openduet/multiagent/work-context";

const task: TaskState = {
  id: "local-fixture",
  role: "architect",
  objective: "Summarize the four verified fixture observations",
  acceptance: ["Respect all saved observations"],
  dependsOn: [],
  status: "running",
  attempt: 1,
};
function fixture(): Checkpoint {
  const input: Checkpoint["input"] = [
    { role: "user", content: task.objective },
  ];
  const calls: Checkpoint["calls"] = [];
  for (let i = 0; i < 4; i++) {
    const id = `native-${i}`;
    const args = { path: `fixture-${i}` };
    const result = `Observation ${i} ${"complete fixture evidence ".repeat(420)}`;
    input.push(
      {
        type: "provider_message",
        provider: "google",
        content: {
          role: "model",
          parts: [
            {
              functionCall: { name: "read_fixture", id, args },
              thoughtSignature: `auth-${i}`,
            },
          ],
        },
      },
      {
        type: "function_call",
        provider: "google",
        nativeId: id,
        call_id: id,
        name: "read_fixture",
        arguments: JSON.stringify(args),
      },
      { type: "function_call_output", call_id: id, output: result },
    );
    calls.push({ id, name: "read_fixture", args, result, state: "completed" });
  }
  return {
    input,
    calls,
    steps: 4,
    model: { model: "gemini-4-neon", effort: "low" },
  };
}

test("a large settled stage persists a compact summary while keeping recent native exchanges and exact evidence", async () => {
  const state = fixture();
  const original = structuredClone(state);
  const view = projectWorkContext(state, task, state.input, 22_000);
  expect(
    view.checkpoint?.completedActions.map((action) => action.callId),
  ).toEqual(["native-0", "native-1"]);
  expect(view.input.slice(-6)).toEqual(original.input.slice(-6));
  expect(JSON.stringify(view.input).length).toBeLessThan(
    JSON.stringify(original.input).length,
  );
  expect(state).toEqual(original);
  const tool = createObservationTool(() => state);
  expect(
    JSON.stringify(
      await tool.execute(
        { callId: "native-0", field: "result", offset: 0, limit: 200 },
        {
          signal: new AbortController().signal,
          toolCallId: "reference",
        },
      ),
    ),
  ).toContain("Observation 0");
});

test("the regular specialist runner saves the compact checkpoint before continuing without replay", async () => {
  const state = fixture();
  let persisted: Checkpoint | undefined;
  let calls = 0;
  const runner = createAgentRunner({
    ownerId: "fixture-owner",
    botId: "openduet",
    research: async () => {
      throw new Error("Unexpected research");
    },
    tools: async () => [],
    call: async (_model, _effort, body) => {
      calls++;
      expect(persisted?.workContext?.completedActions).toHaveLength(2);
      expect(JSON.stringify(body.input)).toContain("Saved task progress");
      expect(JSON.stringify(body.input)).toContain("auth-3");
      expect(JSON.stringify(body.input)).not.toContain("auth-0");
      return {
        status: "completed",
        output: [
          {
            type: "message",
            role: "assistant",
            content: [
              {
                type: "output_text",
                text: JSON.stringify({
                  text: "Done",
                  evidence: ["fixture"],
                  artifacts: [],
                }),
              },
            ],
          },
        ],
      };
    },
  });
  const result = await runner({
    task: { ...task, checkpoint: state },
    dependencies: [],
    signal: new AbortController().signal,
    checkpoint: async (snapshot) => {
      persisted = snapshot;
    },
  });
  expect(calls).toBe(1);
  expect(result.text).toBe("Done");
  expect(persisted?.calls).toEqual(state.calls);
  expect(persisted?.input.slice(0, state.input.length)).toEqual(state.input);
});

test("an ambiguous or unfinished native batch is retained", () => {
  const state = fixture();
  state.calls[0].state = "waiting";
  const view = projectWorkContext(state, task, state.input, 22_000);
  expect(JSON.stringify(view.input)).toContain("auth-0");
  expect(
    view.checkpoint?.completedActions.some(
      (item) => item.callId === "native-0",
    ),
  ).toBe(false);
});
