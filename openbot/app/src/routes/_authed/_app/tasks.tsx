import { createFileRoute, Outlet } from "@tanstack/react-router";
import { ScheduledTasks } from "@/components/routines/scheduled-tasks";

/** Tasks: what needs the person, their tasks, their Bots' suggestions and work. A task opens over it. */
export const Route = createFileRoute("/_authed/_app/tasks")({
  component: TasksRoute,
});

function TasksRoute() {
  return (
    <>
      <ScheduledTasks />
      <Outlet />
    </>
  );
}
