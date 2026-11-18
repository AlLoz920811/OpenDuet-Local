import { PageShell } from "@/components/layout/page-shell";
import { RoutinesList } from "./routines-list";

export function ScheduledTasks() {
  return (
    <PageShell
      className="pt-[92px] pb-[calc(var(--duet-tab-space,0px)+32px)]"
      title="Tareas programadas"
      description="Programa desde el chat una tarea para una fecha y hora concretas o elige que se repita. Aquí puedes consultar su horario y su historial."
    >
      <RoutinesList />
    </PageShell>
  );
}
