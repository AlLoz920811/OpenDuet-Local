import {
  WorkflowWaiting,
  specialistModel,
  type Checkpoint,
  type Outcome,
} from "./contracts";
import type { AgentInput } from "./engine";

/** Read-only steps may retry. Only the approval gateway may dispatch waiting writes. */
export function mediaCheckpoint(input: AgentInput) {
  const state: Checkpoint = structuredClone(
    input.task.checkpoint ?? {
      model: specialistModel(input.task),
      input: [],
      calls: [],
      steps: 0,
    },
  );
  const save = () => input.checkpoint(structuredClone(state));
  async function read(
    id: string,
    name: string,
    args: Record<string, unknown>,
    operation: () => Promise<string>,
    verificationRevision?: number,
  ) {
    let entry = state.calls.find((c) => c.id === id);
    if (entry?.state === "completed" && entry.result) return entry.result;
    if (!entry) {
      entry = { id, name, args, state: "pending" };
      state.calls.push(entry);
    }
    // A process restart may repeat this read. Paid submissions are exclusively handled by action().
    entry.state = "pending";
    if (verificationRevision !== undefined) {
      entry.verificationRevisions = [...new Set([...(entry.verificationRevisions ?? []), verificationRevision])];
    }
    await save();
    input.signal.throwIfAborted();
    const result = await operation();
    entry.result = result;
    entry.state = "completed";
    await save();
    return result;
  }
  async function action(
    id: string,
    name: string,
    args: Record<string, unknown>,
  ) {
    const entry = state.calls.find((c) => c.id === id);
    if (entry?.state === "completed" && entry.result) return entry.result;
    if (!entry) {
      state.calls.push({ id, name, args, state: "waiting" });
      await save();
    }
    if (entry && entry.state !== "waiting")
      throw new WorkflowWaiting(
        "Reviso el recibo de la operación antes de volver a usarla.",
      );
    throw new WorkflowWaiting(
      "Approval required. Call perform_workflow_action with this workflow, task and call id, then resume_multi_agent_workflow.",
    );
  }
  async function finish(outcome: Outcome) {
    state.final = JSON.stringify(outcome);
    await save();
    return outcome;
  }
  return {
    read,
    action,
    finish,
    previous: state.final ? (JSON.parse(state.final) as Outcome) : undefined,
  };
}
