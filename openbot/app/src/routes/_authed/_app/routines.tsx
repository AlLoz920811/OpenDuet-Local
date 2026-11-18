import { createFileRoute } from "@tanstack/react-router";
import { ScheduledTasks } from "@/components/routines/scheduled-tasks";

/** Retain existing routine links while Tasks becomes the scheduling section. */
export const Route = createFileRoute("/_authed/_app/routines")({
  component: ScheduledTasks,
});
