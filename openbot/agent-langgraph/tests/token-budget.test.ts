import { expect, test } from "bun:test";
import {
  AIMessage,
  HumanMessage,
  SystemMessage,
  ToolMessage,
} from "@langchain/core/messages";
import { modelBudgetPolicy } from "../../shared/model-budget";
import { boundedMessages } from "../src/token-budget";

test("LangGraph keeps one system prompt and current tool results without modifying graph history", () => {
  const messages = [
    new SystemMessage("Read AGENTS.md and follow its directives."),
    new HumanMessage("Old question"),
    new AIMessage("x".repeat(90_000)),
    new HumanMessage("Current question"),
    new AIMessage({
      content: "",
      tool_calls: [
        { id: "call", name: "computer_project_instructions", args: {} },
      ],
    }),
    new ToolMessage({
      content: "Project directives and revision",
      name: "computer_project_instructions",
      tool_call_id: "call",
    }),
  ];
  const result = boundedMessages(
    messages,
    [],
    modelBudgetPolicy("anthropic", {}),
  );
  expect(result.omittedTurns).toBe(1);
  expect(
    result.messages.filter((message) => message._getType() === "system"),
  ).toHaveLength(1);
  expect(result.messages[0]!.content).toContain("Read AGENTS.md");
  expect(result.messages[0]!.content).toContain("omitted");
  expect(result.messages.slice(-3)).toEqual(messages.slice(-3));
  expect(messages[0]!.content).not.toContain("omitted");
  expect(messages).toHaveLength(6);
});
