import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import {
  ActivityList,
  AgentCatalog,
  observedDate,
  WorkflowInspection,
} from "@/components/agents/agents-panel";
import { PageShell } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  agentModelsQuery,
  agentRunsQuery,
} from "@/lib/agents/observability-queries";

export function AgentsPage() {
  const runs = useQuery(agentRunsQuery());
  const models = useQuery(agentModelsQuery());
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  const stale = runs.isError || now - runs.dataUpdatedAt > 10_000;
  const modelsStale = models.isError || now - models.dataUpdatedAt > 10_000;
  return (
    <PageShell
      title="Agentes"
      width="wide"
      description="Sigue el trabajo del orquestador y sus especialistas."
    >
      <div className="mb-7 mt-5 flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs leading-5 text-duet-ink-2" role="status">
          <p>
            {runs.isPending
              ? "Conectando con el harness…"
              : stale
                ? "Actividad sin actualizar"
                : "Conectado · Actualiza cada 2 s"}
          </p>
          {runs.dataUpdatedAt ? (
            <p>Última lectura: {observedDate(runs.dataUpdatedAt)}</p>
          ) : null}
        </div>
        <Button
          variant="outline"
          disabled={runs.isFetching || models.isFetching}
          onClick={() => {
            void runs.refetch();
            void models.refetch();
          }}
        >
          Actualizar
        </Button>
      </div>
      {runs.isError || models.isError ? (
        <p role="alert" className="mb-6 text-sm leading-6 text-destructive">
          {runs.isError ? "No se pudo actualizar la actividad. " : ""}
          {models.isError
            ? "No se pudo actualizar la configuración de modelos. "
            : ""}
          Se conserva la última lectura disponible. Pulsa Actualizar para
          reintentar.
        </p>
      ) : null}
      <div className="grid min-w-0 gap-8 xl:grid-cols-[minmax(0,1fr)_15rem]">
        {runs.data ? (
          <ActivityList
            runs={runs.data}
            renderDetail={(run) => (
              <WorkflowInspection run={run} report={models.data} now={now} />
            )}
          />
        ) : (
          <section aria-label="Tareas delegadas">
            <h2 className="text-base font-semibold">Tareas delegadas</h2>
            <p className="mt-5 text-sm text-duet-ink-2">
              {runs.isPending
                ? "Cargando actividad…"
                : "Actividad no disponible."}
            </p>
          </section>
        )}
        {models.data ? (
          <AgentCatalog
            report={models.data}
            runs={runs.data ?? []}
            stale={modelsStale}
            activityUnknown={stale || !runs.data}
          />
        ) : (
          <aside aria-label="Agentes y modelos">
            <h2 className="text-base font-semibold">Agentes y modelos</h2>
            <p className="mt-5 text-sm text-duet-ink-2">
              {models.isPending
                ? "Cargando configuración…"
                : "Configuración no disponible."}
            </p>
          </aside>
        )}
      </div>
    </PageShell>
  );
}
