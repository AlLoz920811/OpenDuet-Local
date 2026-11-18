import { expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { APPROVAL_WAITING_RESULT } from "../src/lib/channels/run-lifecycle";
import { inspectTurn } from "../src/lib/channels/turn-recovery";

test("reconciles receipts by call ID, including reordered results, without crediting a different user's answer", () => {
  const messages: Message[] = [
    { id: "u", role: "user", content: "prueba" },
    { id: "r1", role: "tool", toolCallId: "a", content: "registered" },
    {
      id: "tools",
      role: "assistant",
      toolCalls: ["a", "b"].map((id) => ({
        id,
        type: "function",
        function: { name: id, arguments: "{}" },
      })),
    },
    { id: "r2", role: "tool", toolCallId: "a", content: "registered" },
    {
      id: "r3",
      role: "tool",
      toolCallId: "b",
      content: APPROVAL_WAITING_RESULT,
    },
    { id: "later", role: "user", content: "otro asunto" },
    { id: "other", role: "assistant", content: "respuesta para otra consulta" },
  ];
  expect(inspectTurn(messages, "u")).toEqual({
    answer: "",
    answerId: null,
    recorded: ["a"],
    pending: ["b"],
    superseded: true,
  });
  expect(inspectTurn(messages, "later").answer).toBe(
    "respuesta para otra consulta",
  );
  expect(inspectTurn(messages, "absent").answer).toBe("");
});
