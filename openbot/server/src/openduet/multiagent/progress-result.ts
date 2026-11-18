import { agentModels, publicWorkflow, type Workflow } from "./contracts";

/** Progress replies must not replay the plan and earlier evidence at every approval pause. */
export function workflowProgressResult(run: Workflow) {
  const terminal = ["completed", "failed", "cancelled"].includes(run.status);
  const visible = publicWorkflow(run);
  return {
    id: run.id,
    status: run.status,
    updatedAt: run.updatedAt,
    tasks: visible.tasks.map((task) => ({
      id: task.id,
      role: task.role,
      model: agentModels[task.role].model,
      status: task.status,
      attempt: task.attempt,
      ...(task.reason ? { reason: task.reason } : {}),
      ...(task.verdict
        ? {
            verdict: terminal
              ? task.verdict
              : { accepted: task.verdict.accepted },
          }
        : {}),
      ...(terminal && task.outcome ? { outcome: task.outcome } : {}),
      ...(task.geospatialMaps?.length
        ? { geospatialMaps: task.geospatialMaps }
        : {}),
      pendingAction: task.pendingAction ?? [],
      uncertainActions: task.uncertainActions ?? [],
    })),
    ...(!terminal
      ? {
          resultsDeferred:
            "Completed results remain saved. They are returned when this workflow finishes; get_multi_agent_workflow reads the full evidence if needed now. Perform pendingAction with its exact workflow/task/call IDs before resuming. Never repeat completed effects.",
        }
      : {}),
  };
}
