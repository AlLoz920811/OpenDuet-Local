import { UI_LOCALE } from "@/lib/locale";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useId, useState } from "react";
import { PageSection, PageShell } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { appConfig } from "@/lib/generated/application-config";
import {
  createLearningContainer,
  learningAutomaticQueryOptions,
  learningDeliveryQueryOptions,
  learningKeys,
  learningOverviewQueryOptions,
  learningSettingsQueryOptions,
  saveLearningSettings,
} from "@/lib/learning/queries";
import type {
  LearningAutoAssignState,
  LearningSettings,
  LearningTarget,
} from "@openbot/shared/learning";

export const Route = createFileRoute("/_authed/admin/learning")({
  component: LearningPage,
});
const selectClass = "w-full rounded-md border bg-background px-3 py-2 text-sm";

/** What automatic assignment found, in words, or nothing when there is nothing to say. */
function automaticMessage(
  automatic: LearningAutoAssignState | null | undefined,
  settings: LearningSettings,
): string | undefined {
  if (!automatic) return undefined;
  if (
    automatic.state === "assigned" &&
    settings.defaultTarget?.containerId === automatic.containerId
  )
    return `${appConfig.brand.productName} asignó automáticamente el contenedor «${automatic.containerId}» de este proyecto de Intelligence. Puedes cambiarlo aquí.`;
  if (automatic.state === "absent")
    return `Este proyecto de Intelligence aún no tiene el contenedor «${automatic.containerId}» de Learning. No se recopilan datos.`;
  if (automatic.state === "not_entitled")
    return "El plan de este proyecto de Intelligence no incluye Learning. No se asignó ningún contenedor.";
  if (automatic.state === "unavailable")
    return `No se pudo conectar con Intelligence para buscar el contenedor de Learning del proyecto. ${appConfig.brand.productName} will try again.`;
  return undefined;
}

function TargetFields({
  target,
  onChange,
  label,
}: {
  target: LearningTarget | null;
  onChange: (target: LearningTarget | null) => void;
  label: string;
}) {
  const fieldId = useId();
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="grid gap-2 text-sm" htmlFor={`${fieldId}-container`}>
        {label} identificación de contenedores
        <Input
          id={`${fieldId}-container`}
          aria-label={`Identificación de contenedores ${label}`}
          value={target?.containerId ?? ""}
          maxLength={64}
          placeholder="support-learning"
          onChange={(event) =>
            onChange(
              event.target.value
                ? { ...target, containerId: event.target.value }
                : null,
            )
          }
        />
      </label>
      <label className="grid gap-2 text-sm" htmlFor={`${fieldId}-revision`}>
        Revisión exacta (opcional)
        <Input
          id={`${fieldId}-revision`}
          aria-label={`Revisión ${label}`}
          value={target?.revision ?? ""}
          disabled={!target}
          placeholder="Última publicación"
          maxLength={256}
          onChange={(event) => {
            if (target)
              onChange({
                containerId: target.containerId,
                ...(event.target.value ? { revision: event.target.value } : {}),
              });
          }}
        />
      </label>
    </div>
  );
}

/**
 * The missing container, and how it gets made: a button when this deployment holds a credential that
 * can create it, and always the exact steps for an operator, since the runtime key cannot.
 */
function ContainerSetup({
  automatic,
}: {
  automatic: Extract<LearningAutoAssignState, { state: "absent" }>;
}) {
  const queryClient = useQueryClient();
  const create = useMutation({
    mutationFn: createLearningContainer,
    onSuccess: async (next) => {
      queryClient.setQueryData(learningKeys.automatic, next);
      await queryClient.invalidateQueries({ queryKey: learningKeys.all });
    },
  });
  return (
    <div className="grid gap-2 rounded-md border p-3 text-sm">
      {automatic.canCreate && (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            disabled={create.isPending}
            onClick={() => create.mutate()}
          >
            {create.isPending
              ? "Creando…"
              : `Crear el contenedor ${automatic.containerId}`}
          </Button>
          <span className="text-muted-foreground">
            Usa la credencial de este despliegue, no la clave de tiempo de
            ejecución.
          </span>
        </div>
      )}
      {(create.error || automatic.createError) && (
        <p role="alert" className="text-destructive">
          {create.error?.message ?? automatic.createError}
        </p>
      )}
      {automatic.instructions && (
        <p>
          <span className="font-medium">Para crearlo: </span>
          {automatic.instructions}
        </p>
      )}
    </div>
  );
}

export function LearningPage() {
  const queryClient = useQueryClient();
  const settingsQuery = useQuery(learningSettingsQueryOptions());
  const automatic = useQuery(learningAutomaticQueryOptions());
  const agents = useQuery(agentListQueryOptions());
  const hiddenAgents = useQuery(agentListQueryOptions(true));
  const roster = [...(agents.data ?? []), ...(hiddenAgents.data ?? [])];
  const [draft, setDraft] = useState<LearningSettings | null>(null);
  const [selected, setSelected] = useState("");
  const [saved, setSaved] = useState(false);
  const overview = useQuery(
    learningOverviewQueryOptions(selected || undefined),
  );
  const delivery = useQuery(learningDeliveryQueryOptions(selected));
  const settings = draft ?? settingsQuery.data;
  // About what is saved, so it steps aside while an edit is in progress.
  const automaticNote =
    settingsQuery.data && !draft
      ? automaticMessage(automatic.data, settingsQuery.data)
      : undefined;
  const save = useMutation({
    mutationFn: saveLearningSettings,
    onSuccess: async (next) => {
      queryClient.setQueryData(learningKeys.settings, next);
      setDraft(null);
      setSaved(true);
      await queryClient.invalidateQueries({ queryKey: learningKeys.all });
    },
  });
  function change(next: LearningSettings) {
    setDraft(next);
    setSaved(false);
    save.reset();
  }
  const botIds = [
    ...new Set([
      ...roster.map((agent) => agent.id),
      ...Object.keys(settings?.agents ?? {}),
    ]),
  ];
  const nameFor = (id: string) =>
    roster.find((agent) => agent.id === id)?.name ?? id;
  const snapshot = overview.data;

  return (
    <PageShell
      title="Aprendizaje automático"
      description="Aprende de conversaciones terminadas, revisa las habilidades que propone Inteligencia y da habilidades publicadas a asistentes."
    >
      <PageSection
        title="Participación"
        description={`Los cambios de contenedor se aplican a nuevas conversaciones. Los existentes mantienen su primer contenedor. Los contenedores ya deben existir en el mismo proyecto de Inteligencia. Hasta que usted guarde aquí, ${appConfig.brand.productName} utiliza el contenedor de openbot de ese proyecto.`}
      >
        {settingsQuery.isPending && (
          <p role="status">Cargando Ajustes de aprendizaje…</p>
        )}
        {settingsQuery.error && (
          <p role="alert" className="text-destructive">
            {settingsQuery.error.message}
          </p>
        )}
        {settings && (
          <form
            className="grid gap-5"
            onSubmit={(event) => {
              event.preventDefault();
              save.mutate(settings);
            }}
          >
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={settings.enabled}
                onChange={(event) =>
                  change({ ...settings, enabled: event.target.checked })
                }
              />
              Activar el aprendizaje automático y la entrega de habilidades
            </label>
            <TargetFields
              label="Predeterminado"
              target={settings.defaultTarget}
              onChange={(defaultTarget) =>
                change({ ...settings, defaultTarget })
              }
            />
            {automaticNote && (
              <p role="status" className="text-sm">
                {automaticNote}
              </p>
            )}
            {!draft && automatic.data?.state === "absent" && (
              <ContainerSetup automatic={automatic.data} />
            )}
            <p className="text-muted-foreground text-sm">
              Sin defecto, asistentes sin su propio contenedor se dejan fuera.
              IDs son de 1 a 64 letras minúsculas, números y un solo hyphens.
              Dejar la revisión vacía para utilizar las últimas habilidades
              publicadas.
            </p>
            <fieldset className="grid gap-4">
              <legend className="mb-3 font-medium">
                Participación de los asistente
              </legend>
              {(agents.error || hiddenAgents.error) && (
                <p role="alert" className="text-destructive">
                  No se pudo cargar la lista asistente. Los ajustes guardados
                  para cada asistente están abajo.
                </p>
              )}
              {botIds.map((id) => {
                const override = settings.agents[id];
                const mode = !Object.hasOwn(settings.agents, id)
                  ? "inherit"
                  : override === null
                    ? "exclude"
                    : "container";
                return (
                  <div key={id} className="grid gap-3 rounded-lg border p-4">
                    <label className="grid gap-2 text-sm font-medium">
                      {nameFor(id)}
                      <select
                        className={selectClass}
                        aria-label={`Participación de ${nameFor(id)}`}
                        value={mode}
                        onChange={(event) => {
                          const mappings = { ...settings.agents };
                          if (event.target.value === "inherit")
                            delete mappings[id];
                          else
                            mappings[id] =
                              event.target.value === "exclude"
                                ? null
                                : {
                                    containerId:
                                      settings.defaultTarget?.containerId ?? "",
                                  };
                          change({ ...settings, agents: mappings });
                        }}
                      >
                        <option value="inherit">Uso predeterminado</option>
                        <option value="exclude">Salir del aprendizaje</option>
                        <option value="container">
                          Use un contenedor específico
                        </option>
                      </select>
                    </label>
                    {mode === "container" && (
                      <TargetFields
                        label={nameFor(id)}
                        target={override ?? null}
                        onChange={(target) =>
                          change({
                            ...settings,
                            agents: {
                              ...settings.agents,
                              [id]: target ?? { containerId: "" },
                            },
                          })
                        }
                      />
                    )}
                  </div>
                );
              })}
            </fieldset>
            <div className="flex items-center gap-3">
              <Button type="submit" disabled={save.isPending}>
                {save.isPending
                  ? "Salvando…"
                  : "Guardar configuración de aprendizaje"}
              </Button>
              {saved && (
                <p role="status" className="text-sm">
                  Ajustes guardados.
                </p>
              )}
            </div>
            {save.error && (
              <p role="alert" className="text-destructive">
                {save.error.message}
              </p>
            )}
          </form>
        )}
      </PageSection>
      <PageSection
        title="Revisión y publicación"
        description="Estudios de inteligencia terminaron las conversaciones y proponen habilidades. Revise y publique en Inteligencia. Los bots solo usan habilidades publicadas."
      >
        <div className="grid gap-4">
          <label className="grid gap-2 text-sm">
            Mostrar el contenedor para
            <select
              className={selectClass}
              value={selected}
              onChange={(event) => setSelected(event.target.value)}
            >
              <option value="">Despliegue predeterminado</option>
              {botIds.map((id) => (
                <option key={id} value={id}>
                  {nameFor(id)}
                </option>
              ))}
            </select>
          </label>
          {overview.isPending && <p role="status">Comprobando Inteligencia…</p>}
          {overview.error && (
            <p role="alert" className="text-destructive">
              {overview.error.message}
            </p>
          )}
          {snapshot && (
            <>
              <p className="text-sm">
                {snapshot.configuration === "configured"
                  ? `${snapshot.container?.name} (${snapshot.container?.id})`
                  : snapshot.configuration === "invalid"
                    ? "El contenedor seleccionado o su instrumentación no está disponible."
                    : snapshot.configuration === "selection_required"
                      ? "Elige un asistente, o establezca un contenedor predeterminado."
                      : "No se asigna ningún contenedor de aprendizaje."}
              </p>
              <dl className="grid grid-cols-2 gap-4 rounded-lg border p-4 text-sm">
                <div>
                  <dt className="text-muted-foreground">Listos.</dt>
                  <dd className="font-semibold text-xl">
                    {snapshot.pendingThreadCount}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">
                    Candidatos a revisión
                  </dt>
                  <dd className="font-semibold text-xl">
                    {snapshot.pendingCandidateCount}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">
                    Habilidades publicadas
                  </dt>
                  <dd className="font-semibold text-xl">
                    {snapshot.publishedSkillCount}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Información general</dt>
                  <dd className="font-semibold text-xl">
                    {snapshot.insightCount}
                  </dd>
                </div>
              </dl>
              <p className="text-sm">
                {snapshot.hasActiveRun
                  ? "Se está produciendo un análisis."
                  : snapshot.latestRunStatus
                    ? `Último análisis: ${snapshot.latestRunStatus}.`
                    : "Todavía no se ha realizado ningún análisis."}
              </p>
              <div className="flex flex-wrap gap-4 text-sm underline">
                <a
                  href={snapshot.links.learning}
                  target="_blank"
                  rel="noreferrer"
                >
                  Gestionar el aprendizaje en inteligencia
                </a>
                {snapshot.links.candidates && (
                  <a
                    href={snapshot.links.candidates}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Examinar candidatos de aptitudes
                  </a>
                )}
                {snapshot.links.runs && (
                  <a
                    href={snapshot.links.runs}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Ver análisis se ejecuta
                  </a>
                )}
              </div>
            </>
          )}
          {selected && (
            <div className="grid gap-2 rounded-lg border p-4 text-sm">
              <h3 className="font-medium">Entrega de habilidades</h3>
              {delivery.isPending ? (
                <p>Comprobando la entrega…</p>
              ) : delivery.error ? (
                <p role="alert">{delivery.error.message}</p>
              ) : (
                delivery.data && (
                  <>
                    <p>
                      {!delivery.data.configured
                        ? "La entrega está fuera para este asistente."
                        : !delivery.data.initialized
                          ? "Esperando la primera instantánea de habilidad verificada."
                          : delivery.data.stale
                            ? "Usando la última instantánea verificada. Un refresco está pendiente."
                            : "Una instantánea verificada está disponible."}
                    </p>
                    {delivery.data.revision && (
                      <p>Revisión cargada: {delivery.data.revision}</p>
                    )}
                    {delivery.data.lastCheckedAt && (
                      <p>
                        Última comprobación:{" "}
                        {new Date(delivery.data.lastCheckedAt).toLocaleString(
                          UI_LOCALE,
                        )}
                      </p>
                    )}
                    {delivery.data.error && (
                      <p role="alert">{delivery.data.error.message}</p>
                    )}
                  </>
                )
              )}
            </div>
          )}
          <Button
            type="button"
            variant="outline"
            disabled={overview.isFetching || delivery.isFetching}
            onClick={() => {
              void overview.refetch();
              if (selected) void delivery.refetch();
            }}
          >
            Estado de referencia
          </Button>
          <p className="text-muted-foreground text-sm">
            Gestión de Aprendizaje necesita su cuenta de Inteligencia y acceso
            al proyecto. {appConfig.brand.productName} mantiene las credenciales
            del proyecto en el servidor. Apagar Aprendizaje aquí mantiene
            configuraciones y asignaciones de conversaciones. Horarios y
            publicación de la estancia en Inteligencia.
          </p>
        </div>
      </PageSection>
    </PageShell>
  );
}
