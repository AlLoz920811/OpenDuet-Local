import { type BaseMessage, SystemMessage } from "@langchain/core/messages";
import {
  estimateTokens,
  fitHistory,
  HISTORY_NOTICE,
  type ModelBudgetPolicy,
} from "../../shared/model-budget";

export function boundedMessages(
  messages: BaseMessage[],
  tools: unknown,
  policy: ModelBudgetPolicy,
  directory = "",
) {
  if (directory) {
    messages = [...messages];
    const index = messages.findIndex(
      (message) => message._getType() === "system",
    );
    if (index < 0) messages.unshift(new SystemMessage(directory));
    else
      messages[index] = new SystemMessage({
        ...messages[index],
        content: `${messages[index].content}\n\n${directory}`,
      });
  }
  const fitted = fitHistory({
    messages,
    role: (message) =>
      message._getType() === "human" ? "user" : message._getType(),
    cost: messageTokens,
    instructions: (message) =>
      message.name === "computer_project_instructions" ||
      ("tool_calls" in message &&
        Array.isArray(message.tool_calls) &&
        message.tool_calls.some(
          (call) => call.name === "computer_project_instructions",
        )),
    budget: policy.inputTokens,
    overhead: estimateTokens(tools) + estimateTokens(HISTORY_NOTICE) + 128,
  });
  if (fitted.omittedTurns) {
    const firstSystem = fitted.messages.findIndex(
      (message) => message._getType() === "system",
    );
    if (firstSystem < 0)
      fitted.messages.unshift(new SystemMessage(HISTORY_NOTICE));
    else
      fitted.messages[firstSystem] = new SystemMessage({
        ...fitted.messages[firstSystem],
        content: `${fitted.messages[firstSystem].content}\n\n${HISTORY_NOTICE}`,
      });
  }
  return fitted;
}

function messageTokens(message: BaseMessage) {
  return (
    12 +
    estimateTokens(message.content) +
    estimateTokens(message.additional_kwargs) +
    estimateTokens("tool_calls" in message ? message.tool_calls : undefined)
  );
}
