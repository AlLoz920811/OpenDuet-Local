import { type Checkpoint, type Outcome, type TaskState, specialistModel } from "./contracts";
import { receiptObject } from "./receipt";

function preview(value: unknown, limit: number) {
  return typeof value === "string"
    ? { text: value.slice(0, limit), truncated: value.length > limit }
    : undefined;
}

/** Share the original command observations, not a receipt quoted by Testing. */
export function testingEvidenceFor(
  consumer: Pick<TaskState, "role" | "dependsOn">,
  source: TaskState,
) {
  if (
    consumer.role !== "software_qa" ||
    source.role !== "testing" ||
    source.status !== "completed" ||
    !source.verdict?.accepted
  ) return {};
  const calls = (source.checkpoint?.calls ?? []).filter(
    (call) => call.name === "computer_run_command" && !call.reusedFromCallId,
  );
  const limit = Math.floor(2200 / Math.max(1, consumer.dependsOn.length));
  return {
    testingExecution: {
      commandCount: calls.length,
      omittedCommands: Math.max(0, calls.length - 3),
      receipts: calls.slice(-3).map((call) => {
        const receipt = receiptObject(call, { allowTruncated: true });
        const observed = typeof receipt?.exitCode === "number" ? receipt : undefined;
        return {
          callId: call.id,
          state: call.state,
          ...(observed && {
            exitCode: observed.exitCode,
            timedOut: observed.timedOut,
            truncated: observed.truncated,
            stdout: preview(observed.stdout, limit),
            stderr: preview(observed.stderr, Math.ceil(limit / 3)),
          }),
        };
      }),
    },
  };
}

export type SpecialistDependency = { id: string; outcome: Outcome } &
  ReturnType<typeof testingEvidenceFor>;

/** Shared initial context for a new specialist and a pre-first-call recovery. */
export function initialSpecialistCheckpoint(
  task: TaskState,
  dependencies: SpecialistDependency[],
  workflowId?: string,
  workflowObjective?: string,
): Checkpoint {
  return {
    model: specialistModel(task),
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
