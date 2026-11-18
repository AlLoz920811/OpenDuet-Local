import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { client } from "@/lib/client";
import { routineKeys } from "./queries";

/** Writes against the signed-in person's explicit scheduled tasks. */

const FALLBACK = "No se pudo modificar la rutina.";

export type RoutineForm = {
  instruction: string;
  cron: string;
  timezone: string;
  channelId: string;
  enabled: boolean;
};

export function saveRoutineMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: ({
      id,
      agentId,
      ...body
    }: RoutineForm & { id?: string; agentId: string }) =>
      client(id ? `/api/routines/${encodeURIComponent(id)}` : "/api/routines", {
        method: id ? "PATCH" : "POST",
        body: id ? body : { ...body, agentId },
        fallback: "No se pudo guardar la tarea programada.",
      }),
    onSuccess: () => invalidateRoutines(queryClient),
  });
}

function invalidateRoutines(queryClient: QueryClient) {
  return queryClient.invalidateQueries({ queryKey: routineKeys.all });
}

/** Switch one routine on or off. Immediate; there is no save. */
export function setRoutineEnabledMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (variables: { id: string; enabled: boolean }) =>
      client(`/api/routines/${encodeURIComponent(variables.id)}/enabled`, {
        method: "PUT",
        body: { enabled: variables.enabled },
        fallback: FALLBACK,
      }),
    onSuccess: () => invalidateRoutines(queryClient),
  });
}

export function deleteRoutineMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (id: string) =>
      client(`/api/routines/${encodeURIComponent(id)}`, {
        method: "DELETE",
        fallback: FALLBACK,
      }),
    onSuccess: () => invalidateRoutines(queryClient),
  });
}

/**
 * Run now — the Test button. This DOES REAL WORK: the Bot carries out the instruction in the
 * routine's channel exactly as a scheduled firing would. Refused for a paused routine.
 */
export function runRoutineNowMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (id: string) =>
      client(`/api/routines/${encodeURIComponent(id)}/run`, {
        method: "POST",
        fallback: "No se pudo iniciar la rutina.",
      }),
    onSuccess: () => invalidateRoutines(queryClient),
  });
}
