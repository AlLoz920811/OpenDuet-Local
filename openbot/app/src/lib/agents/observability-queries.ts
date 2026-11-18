import type {
  AgentModelsReport,
  WorkflowDetail,
  WorkflowSummary,
} from "@openbot/shared/multiagent-observability";
import { queryOptions } from "@tanstack/react-query";
import { client } from "@/lib/client";

const poll = {
  refetchInterval: 2_000,
  refetchIntervalInBackground: false,
  retry: false,
} as const;
export const agentRunsQuery = () =>
  queryOptions({
    queryKey: ["agent-observability", "runs"],
    queryFn: ({ signal }) =>
      client<WorkflowDetail[]>("/api/multi-agent", "runs", {
        signal,
        fallback: "No se pudo actualizar la actividad.",
      }),
    select: (runs): WorkflowSummary[] =>
      runs.map((run) => ({
        id: run.id,
        botId: run.botId,
        objective: run.objective,
        status: run.status,
        createdAt: run.createdAt,
        updatedAt: run.updatedAt,
        tasks: run.tasks.map((task) => ({
          id: task.id,
          role: task.role,
          objective: task.objective,
          status: task.status,
          dependsOn: task.dependsOn,
          attempt: task.attempt,
          pendingAction: task.pendingAction,
          uncertainActions: task.uncertainActions,
          model: run.events.findLast(
            (event) =>
              event.taskId === task.id && event.type === "agent.started",
          )?.model,
        })),
      })),
    ...poll,
  });
export const agentModelsQuery = () =>
  queryOptions({
    queryKey: ["agent-observability", "models"],
    queryFn: async ({ signal }): Promise<AgentModelsReport> =>
      (
        await client("/api/multi-agent/models", {
          signal,
          fallback: "No se pudieron consultar los modelos.",
        })
      ).json(),
    ...poll,
  });
export const agentRunQuery = (id: string) =>
  queryOptions({
    queryKey: ["agent-observability", "run", id],
    queryFn: async ({ signal }): Promise<WorkflowDetail> =>
      (
        await client(`/api/multi-agent/${encodeURIComponent(id)}`, {
          signal,
          fallback: "No se pudo cargar el detalle de la tarea.",
        })
      ).json(),
    ...poll,
  });
