import type { Task, ToolCall } from "./contracts";
import { receiptObject } from "./receipt";

const prefix = "mcp__windows-desktop__";
const focusTool = prefix + "focus_window";
const snapshotTool = prefix + "snapshot";
const readTools = new Set([
  "load_tools",
  "read_observation",
  "computer_screenshot",
  prefix + "list_windows",
  snapshotTool,
]);

export class RepeatedWindowFocus extends Error {
  constructor() {
    super(
      "El intento anterior de activar esa ventana no se confirmó. Detuve la comprobación para evitar un segundo cambio de foco.",
    );
  }
}

export function focusedObservation(
  task: Task,
  calls: ToolCall[],
  pending: ToolCall,
) {
  const activating = pending.name === focusTool;
  if (task.role !== "visual" || (!activating && pending.name !== snapshotTool))
    return;
  const index = calls.indexOf(pending);
  if (index < 1) return;
  const history = calls.slice(0, index);
  const focus = history.findLast(
    (c) =>
      c.name === focusTool &&
      c.args.windowId === pending.args.windowId &&
      c.state === "completed" &&
      !c.reusedFromCallId,
  );
  if (!focus) return;
  const receipt = receiptObject(focus, { allowTruncated: true });
  const window = receipt?.window as Record<string, unknown> | undefined;
  if (
    !window ||
    window.id !== pending.args.windowId ||
    window.foreground !== true ||
    typeof window.title !== "string" ||
    typeof window.pid !== "number" ||
    typeof receipt?.snapshotId !== "string" ||
    typeof receipt.observedAt !== "string" ||
    typeof receipt.text !== "string" ||
    !receipt.text.startsWith("UI Tree:")
  ) {
    // An error can be a settled call even when the provider performed no action.
    if (activating) throw new RepeatedWindowFocus();
    return;
  }
  const goal = [task.objective, ...task.acceptance]
    .join(" ")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase();
  const singleFocus =
    activating && /\b(?:una (?:sola |unica )?vez|once|one time)\b/.test(goal);
  if (!singleFocus) {
    if (
      task.requiredTools?.some(
        (name) => name !== focusTool && !readTools.has(name),
      )
    )
      return;
    if (
      !/\b(?:lee|leer|lectura|inspeccion\w*|observ\w*|read|inspect|identifica\w*|describe|comprueba\w*|confirma\w*)\b/.test(
        goal,
      )
    )
      return;
    if (
      /\b(?:otra vez|de nuevo|nueva captura|segunda captura|espera|actualiza|again|refresh|wait|twice|second snapshot|comparar|compara)\b/.test(
        goal,
      )
    )
      return;
    if (
      history
        .slice(history.indexOf(focus) + 1)
        .some((c) => !readTools.has(c.name) && c.reusedFromCallId !== focus.id)
    )
      return;
  }
  // Historical evidence describes the first activation; it cannot authorize input.
  return {
    id: focus.id,
    result: JSON.stringify({
      window,
      text: receipt.text,
      observedAt: receipt.observedAt,
      truncated: receipt.truncated,
      historicalObservation: true,
      source: "focus_window",
      sourceCallId: focus.id,
    }),
  };
}
