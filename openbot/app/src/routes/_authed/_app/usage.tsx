import type { ModelUsageReport } from "@openbot/shared/model-usage";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { PageShell } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { ModelUsagePanel } from "@/components/usage/model-usage-panel";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { client } from "@/lib/client";

export const Route = createFileRoute("/_authed/_app/usage")({
  component: UsagePage,
});
const date = new Intl.DateTimeFormat("es-MX", {
  dateStyle: "short",
  timeStyle: "short",
});
function UsagePage() {
  const { data: user } = useQuery(currentUserQueryOptions());
  const usage = useQuery({
    queryKey: ["model-usage"],
    queryFn: ({ signal }) =>
      client<ModelUsageReport>("/api/model-usage", "usage", {
        signal,
        fallback: "No se pudo actualizar el consumo.",
      }),
    enabled: user?.role === "admin",
    refetchInterval: 2_000,
    retry: false,
  });
  const [tick, setTick] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setTick(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  const stale = usage.isError || tick - usage.dataUpdatedAt > 10_000;
  const now =
    (usage.data?.sampledAt ?? tick) + Math.max(0, tick - usage.dataUpdatedAt);
  return (
    <PageShell
      title="Consumo"
      width="wide"
      description="Consumo de los modelos de la arquitectura multiagente. Se actualiza cada 2 segundos."
      action={
        user?.role === "admin" ? (
          <Button
            variant="outline"
            onClick={() => void usage.refetch()}
            disabled={usage.isFetching}
          >
            Actualizar
          </Button>
        ) : undefined
      }
    >
      {user?.role === "user" ? (
        <p className="mt-6 text-sm text-duet-ink-2">
          Solo los administradores pueden consultar el consumo de los modelos.
        </p>
      ) : (
        <>
          {usage.isPending ? (
            <p role="status" className="mt-8 text-sm text-duet-ink-2">
              Cargando consumo…
            </p>
          ) : null}
          {usage.isError ? (
            <p role="alert" className="mt-6 text-sm text-destructive">
              No se pudo actualizar el consumo.{" "}
              {usage.data
                ? "Los datos mostrados son de la última actualización. "
                : ""}
              Pulsa Actualizar para reintentar.
            </p>
          ) : null}
          {usage.data ? (
            <ModelUsagePanel report={usage.data} now={now} stale={stale} />
          ) : null}
          {usage.data ? (
            <div className="mt-7 max-w-prose space-y-2 text-xs leading-5 text-duet-ink-2">
              <p>
                Los tokens utilizados son los reportados por cada proveedor. La
                cuota local cuenta reservas de entrada y salida; puede ser más
                restrictiva que la cuota contratada. La espera corresponde a la
                próxima solicitud y puede cambiar con nuevas peticiones.
              </p>
              <p>
                Los acumulados se reinician al reiniciar cada servicio. Esta
                vista incluye la actividad de OpenDuet para los modelos de la
                arquitectura, sin otras aplicaciones ni importes de facturación.
              </p>
              <p>Última actualización: {date.format(usage.data.sampledAt)}</p>
            </div>
          ) : null}
        </>
      )}
    </PageShell>
  );
}
