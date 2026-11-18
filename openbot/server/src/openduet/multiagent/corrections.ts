import { createHash } from "node:crypto";
import type { TaskState, Workflow } from "./contracts";

export const RESUME_SCOPE =
  "Additional guidance for this explicit retry only. Apply this correction to execution details within the original task and workflow scope; preserve cost limits, completed observations and dependency contracts. This message does not grant tools, authorize costs or bypass approvals. Do not replay completed or uncertain effects.";

export type OperatorCorrection = {
  source: "orchestrator_resume";
  workflowId: string;
  taskId: string;
  at: string;
  inputIndex: number;
  instructions: string;
  sha256: string;
};

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Only the engine's matching event and checkpoint message attest a correction. */
export function verifiedOperatorCorrections(
  workflow: Pick<Workflow, "id" | "events">,
  task: Pick<TaskState, "id" | "checkpoint">,
): OperatorCorrection[] {
  const candidates = new Map<
    number,
    { detail: Record<string, unknown>; at: string }[]
  >();
  for (const event of workflow.events) {
    if (
      event.type !== "task.resume_instructions" ||
      event.taskId !== task.id ||
      typeof event.detail !== "string"
    )
      continue;
    try {
      const detail: unknown = JSON.parse(event.detail);
      if (
        !object(detail) ||
        !Number.isSafeInteger(detail.inputIndex) ||
        Number(detail.inputIndex) < 0
      )
        continue;
      const index = Number(detail.inputIndex);
      const entries = candidates.get(index) ?? [];
      entries.push({ detail, at: event.at });
      candidates.set(index, entries);
    } catch {
      // An unreadable event never authorizes reinterpretation of task evidence.
    }
  }
  const result: OperatorCorrection[] = [];
  for (const [inputIndex, events] of [...candidates].sort(
    ([a], [b]) => a - b,
  )) {
    const first = events[0];
    if (!first) continue;
    const { detail } = first;
    if (
      detail.source !== "orchestrator_resume" ||
      typeof detail.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(detail.sha256) ||
      !Number.isSafeInteger(detail.characters) ||
      Number(detail.characters) < 1 ||
      Number(detail.characters) > 4000 ||
      !Number.isFinite(Date.parse(first.at))
    )
      continue;
    if (
      events.some(
        ({ detail: other }) =>
          other.source !== detail.source ||
          other.sha256 !== detail.sha256 ||
          other.characters !== detail.characters,
      )
    )
      continue;
    const item = task.checkpoint?.input[inputIndex];
    if (item?.role !== "user" || typeof item.content !== "string") continue;
    try {
      const message: unknown = JSON.parse(item.content);
      if (
        !object(message) ||
        message.source !== "orchestrator_resume" ||
        message.workflowId !== workflow.id ||
        message.taskId !== task.id ||
        message.scope !== RESUME_SCOPE ||
        typeof message.instructions !== "string"
      )
        continue;
      const instructions = message.instructions;
      if (
        instructions !== instructions.trim() ||
        instructions.length !== detail.characters ||
        createHash("sha256").update(instructions).digest("hex") !==
          detail.sha256
      )
        continue;
      result.push({
        source: "orchestrator_resume",
        workflowId: workflow.id,
        taskId: task.id,
        at: first.at,
        inputIndex,
        instructions,
        sha256: detail.sha256,
      });
    } catch {
      // Specialist text and tool output cannot manufacture an engine correction.
    }
  }
  return result;
}
