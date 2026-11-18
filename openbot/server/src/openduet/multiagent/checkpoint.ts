import type { Checkpoint, Outcome, TaskState } from "./contracts";

/** Shared initial context for a new specialist and a pre-first-call recovery. */
export function initialSpecialistCheckpoint(
  task: TaskState,
  dependencies: { id: string; outcome: Outcome }[],
  workflowId?: string,
  workflowObjective?: string,
): Checkpoint {
  return {
    input: [
      {
        role: "user",
        content: JSON.stringify({
          objective: task.objective,
          acceptance: task.acceptance,
          checks: task.checks,
          requiredTools: task.requiredTools,
          dependencies,
          previousResult: task.outcome,
          correction: task.reason,
          workflowContext: {
            workflowId,
            workflowObjective,
            taskId: task.id,
            evaluation:
              "The engine automatically evaluates your structured result after you return it. You do not call an evaluator or approve yourself. The orchestrator receives the workflow ID and evaluated result to close the chat.",
          },
        }),
      },
    ],
    calls: [],
    steps: 0,
  };
}
