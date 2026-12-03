import { expect, test } from "bun:test";
import { threadTurnTimes } from "../src/channels/turn-times";

test("times stay with the prompt across tool continuations and unrelated runs", () => {
  const start = (runId: string, timestamp: number, message: object) => ({ type: "RUN_STARTED", runId, timestamp, input: { messages: [message] } });
  const end = (runId: string, timestamp: number) => ({ type: "RUN_FINISHED", runId, timestamp });
  expect(threadTurnTimes([
    start("a", 100, { id: "question", role: "user" }),
    { runId: "a", timestamp: 140, type: "TOOL_CALL_START", toolCallId: "c" },
    end("a", 150), start("b", 180, { id: "other", role: "user" }),
    start("c", 200, { role: "tool", toolCallId: "c" }), end("c", 260),
    start("unrelated", 500, { role: "tool", toolCallId: "missing" }), end("unrelated", 999),
  ])).toEqual({ question: { started: 100, ended: 260 }, other: { started: 180 } });
});
