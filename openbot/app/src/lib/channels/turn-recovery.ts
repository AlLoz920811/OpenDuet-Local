import type { Message } from "@ag-ui/core";
import { UNANSWERED } from "../copilot/repair-history";
import { messageText } from "../voice/agent-bridge";
import {
  APPROVAL_DECIDED_RESULT,
  isApprovalWaitingResult,
} from "./run-lifecycle";

/** Match replies and receipts only inside this user's turn. A result records an outcome, including errors. */
export function inspectTurn(messages: readonly Message[], userId: string) {
  const anchor = messages.findIndex(
    (message) => message.role === "user" && message.id === userId,
  );
  const calls = new Map<string, string>();
  const receipts = new Set<string>();
  let answer = "";
  let answerId: string | null = null;
  let superseded = false;
  for (let i = anchor + 1; anchor >= 0 && i < messages.length; i++) {
    const message = messages[i];
    if (message.role === "user") {
      superseded = true;
      break;
    }
    if (message.role === "assistant") {
      if (message.toolCalls?.length) {
        answer = "";
        answerId = null;
        for (const call of message.toolCalls)
          calls.set(call.id, call.function.name);
      } else {
        const text = messageText(message).trim();
        if (text) {
          answer = text;
          answerId = message.id;
        }
      }
    }
    if (
      message.role === "tool" &&
      !isApprovalWaitingResult(message) &&
      message.content !== APPROVAL_DECIDED_RESULT &&
      message.content !== UNANSWERED
    ) {
      receipts.add(message.toolCallId);
    }
  }
  const recorded: string[] = [];
  const pending: string[] = [];
  for (const [id, name] of calls)
    (receipts.has(id) ? recorded : pending).push(name);
  return {
    superseded,
    answer: pending.length ? "" : answer,
    answerId: pending.length ? null : answerId,
    recorded,
    pending,
  };
}

export function recoveryNotice(turn: ReturnType<typeof inspectTurn>): string {
  const lines = ["La respuesta final quedó pendiente."];
  if (turn.recorded.length)
    lines.push(
      `Resultados registrados (${turn.recorded.length}): ${turn.recorded.join(", ")}.`,
    );
  if (turn.pending.length)
    lines.push(
      `Sin resultado confirmado (${turn.pending.length}): ${turn.pending.join(", ")}.`,
    );
  return lines.join(" ");
}
