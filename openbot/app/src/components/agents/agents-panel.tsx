import { scoutTeam, softwareDevelopmentTeam } from "@openbot/shared/agent-names";
import type {
  AgentModelsReport,
  ObservedRole,
  TaskSummary,
  WorkflowDetail,
  WorkflowSummary,
  WorkStatus,
} from "@openbot/shared/multiagent-observability";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { DuetIcon } from "@/components/duet/icons";
import { Button } from "@/components/ui/button";
import { agentRunQuery } from "@/lib/agents/observability-queries";
import { cn } from "@/lib/utils";
import { AgentRoleLabel } from "./agent-role-label";

const roles: Record<ObservedRole, { name: string; purpose: string }> = {
  orchestrator: {
    name: "Orquestador",
    purpose: "Planifica y coordina la delegación.",
  },
  architect: {
    name: "Arquitectura",
    purpose: "Diseño técnico y decisiones complejas.",
  },
  developer: { name: "Desarrollo", purpose: "Código, pruebas y correcciones." },
  testing: {
    name: "Testing",
    purpose: "Diseña y ejecuta pruebas. Entrega los resultados y los pasos para reproducir fallos.",
  },
  software_qa: {
    name: "QA de Software",
    purpose: "Revisa criterios, cobertura y registros de ejecución para recomendar una decisión de calidad.",
  },
  researcher: {
    name: "Investigación",
    purpose: "Búsqueda y contraste de fuentes públicas.",
  },
  geospatial: {
    name: "Geoespacial",
    purpose: "Rutas con tráfico, Google Maps, clima y Earth AI.",
  },
  azure: {
    name: "Azure",
    purpose: "Recursos, gastos, infraestructura y despliegues de Azure.",
  },
  operator: {
    name: "Operaciones",
    purpose: "Terminal y herramientas del entorno.",
  },
  visual: {
    name: "Navegación y escritorio",
    purpose: "Navega por sitios e interactúa con las aplicaciones autorizadas.",
  },
  memory: { name: "Memoria", purpose: "Recuperación y síntesis del contexto." },
  productivity: {
    name: "Productividad",
    purpose: "Correo, calendario y organización.",
  },
  scout_prospector: { name: "Prospector B2B", purpose: "Consulta empresas en Apollo." },
  scout_verifier: { name: "Verificador de Compras", purpose: "Contrasta solicitudes y plazos con las fuentes del comprador." },
  scout_analyst: { name: "Analista Comercial", purpose: "Evalúa el encaje de las oportunidades con la oferta de EMULINT." },
  director: {
    name: "Director",
    purpose: "Define el brief, los capítulos y los criterios de entrega.",
  },
  guionista: {
    name: "Guionista",
    purpose: "Organiza el storyboard, los frames y la continuidad.",
  },
  artista: {
    name: "Artista",
    purpose: "Prepara imágenes y conserva la identidad visual.",
  },
  tecnico_render: { name: "Técnico de Render", purpose: "Exporta escenas aprobadas y verifica el video." },
  modelador: {
    name: "Modelador",
    purpose: "Construye escenas, geometría y cámaras en Blender.",
  },
  animador: {
    name: "Animador",
    purpose:
      "Produce las transiciones y verifica la continuidad del movimiento.",
  },
  optimizador: {
    name: "Optimizador",
    purpose: "Mide y mejora medios, carga y fluidez del recorrido.",
  },
  programador: {
    name: "Programador",
    purpose: "Implementa capítulos, controles y pruebas del sitio.",
  },
  disenador: {
    name: "Diseñador",
    purpose: "Adapta la interfaz, tipografía y controles a cada pantalla.",
  },
  auditor: {
    name: "Auditor",
    purpose:
      "Revisa de forma independiente continuidad, interacción y evidencia.",
  },
  publicador: {
    name: "Publicador",
    purpose: "Prepara y verifica la entrega en el destino autorizado.",
  },
  auxiliar: {
    name: "Auxiliar",
    purpose: "Organiza el inventario de archivos y referencias.",
  },
  evaluator: {
    name: "Evaluador",
    purpose: "Comprueba los criterios de aceptación.",
  },
};
function roleName(role: string, report?: AgentModelsReport) {
  return (
    report?.profiles?.find((profile) => profile.role === role)?.displayName ||
    roles[role as ObservedRole]?.name ||
    role
  );
}
const statuses: Record<WorkStatus, string> = {
  pending: "En cola",
  running: "En curso",
  reviewing: "En revisión",
  completed: "Completada",
  waiting: "En espera",
  failed: "Fallida",
  cancelled: "Cancelada",
};
const date = new Intl.DateTimeFormat("es-MX", {
  dateStyle: "short",
  timeStyle: "short",
});
export function observedDate(value: string | number) {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime())
    ? "Fecha no disponible"
    : date.format(parsed);
}
const active = (run: WorkflowSummary) =>
  ["pending", "running", "waiting"].includes(run.status);
const attention = (run: WorkflowSummary) =>
  ["waiting", "failed"].includes(run.status) ||
  run.tasks.some(
    (task) => task.status === "waiting" || task.status === "failed",
  );
const priority = (run: WorkflowSummary) =>
  attention(run) ? 0 : active(run) ? 1 : 2;

export function WorkBadge({ status }: { status: WorkStatus }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 text-xs font-medium",
        status === "failed"
          ? "text-destructive"
          : status === "running" || status === "reviewing"
            ? "text-duet-accent"
            : "text-duet-ink-2",
      )}
    >
      <DuetIcon
        size={14}
        name={
          status === "completed"
            ? "checkCircle"
            : status === "waiting" || status === "failed"
              ? "alert"
              : status === "cancelled"
                ? "stop"
                : "clock"
        }
      />
      {statuses[status]}
    </span>
  );
}

function waitLabel(
  task: TaskSummary,
  tasks: TaskSummary[],
  report?: AgentModelsReport,
) {
  if (task.uncertainActions?.length)
    return "Resultado incierto de una herramienta. Revisa la conversación antes de reintentar.";
  if (task.pendingAction?.length)
    return `Aprobación pendiente: ${task.pendingAction.map((call) => call.tool).join(", ")}. Resuélvela en la conversación.`;
  if (task.status === "waiting")
    return "Ejecución en espera. Consulta el detalle para conocer el motivo.";
  const dependencies = tasks.filter(
    (item) => task.dependsOn.includes(item.id) && item.status !== "completed",
  );
  if (task.status === "pending" && dependencies.length)
    return `Espera a: ${dependencies.map((item) => roleName(item.role, report)).join(", ")}.`;
  return undefined;
}

export function AgentCatalog({
  report,
  runs,
  stale,
  activityUnknown,
}: {
  report: AgentModelsReport;
  runs: WorkflowSummary[];
  stale: boolean;
  activityUnknown: boolean;
}) {
  const current = runs.filter(active);
  const tasks = current.flatMap((run) => run.tasks);
  return (
    <aside
      aria-labelledby="agent-catalog-title"
      className="min-w-0 border-t border-duet-hair pt-6 xl:border-t-0 xl:border-l xl:pl-6 xl:pt-0"
    >
      <h2 id="agent-catalog-title" className="text-base font-semibold">
        Agentes y modelos
      </h2>
      <p className="mt-1 text-xs leading-5 text-duet-ink-2">
        Configuración del harness
      </p>
      <div className="mt-3 divide-y divide-duet-hair">
        {(Object.keys(report.agents) as ObservedRole[]).map((role) => {
          const config = report.agents[role];
          if (!config) return null;
          const profile = report.profiles?.find((item) => item.role === role);
          const skills =
            profile?.skills ??
            report.skillAssignments?.[role as TaskSummary["role"]];
          const model = report.models.find(
            (item) => item.model === config.model,
          );
          const running = tasks.filter((task) =>
            role === "evaluator"
              ? task.status === "reviewing"
              : task.role === role && task.status === "running",
          ).length;
          const waiting = tasks.filter(
            (task) => task.role === role && task.status === "waiting",
          ).length;
          const state = activityUnknown
            ? "Actividad sin datos actuales"
            : role === "orchestrator"
              ? current.length
                ? `${current.length} ${current.length === 1 ? "flujo abierto" : "flujos abiertos"}`
                : "Sin flujos en curso"
              : running
                ? `${running} ${role === "evaluator" ? "en revisión" : "en ejecución"}`
                : waiting
                  ? `${waiting} en espera`
                  : "Sin tareas en curso";
          return (
            <div key={role} className="py-4" data-agent-role={role}>
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <h3 className="text-sm font-semibold">
                  <AgentRoleLabel role={role}>
                    {roleName(role, report)}
                  </AgentRoleLabel>
                </h3>
              </div>
              <p className="mt-1 break-all text-sm text-duet-ink">
                {config.model}
              </p>
              <p
                className={cn(
                  "mt-1 text-xs leading-5",
                  !activityUnknown &&
                    (running || (role === "orchestrator" && current.length))
                    ? "text-duet-accent"
                    : "text-duet-ink-2",
                )}
              >
                {state}
              </p>
              <details className="mt-1 text-xs text-duet-ink-2">
                <summary className="min-h-11 cursor-pointer content-center rounded-sm focus-visible:outline-2 focus-visible:outline-duet-accent">
                  Configuración y verificación
                </summary>
                <p className="leading-5">
                  {roles[role]?.purpose ??
                    profile?.purpose ??
                    "Perfil configurado por el servidor."}
                </p>
                {softwareDevelopmentTeam.roles.has(role) && (
                  <p className="mt-1">{softwareDevelopmentTeam.name}</p>
                )}
                {scoutTeam.roles.has(role) && <p className="mt-1">{scoutTeam.name}</p>}
                {skills && (
                  <details className="mt-2">
                    <summary className="min-h-11 cursor-pointer content-center rounded-sm focus-visible:outline-2 focus-visible:outline-duet-accent">
                      {skills.length} skills asignadas
                    </summary>
                    <ul
                      aria-label={`Skills de ${roleName(role, report)}`}
                      className="mt-1 max-h-48 overflow-y-auto break-words pl-4"
                    >
                      {skills.map((skill) => (
                        <li key={skill.slug}>{skill.title}</li>
                      ))}
                    </ul>
                  </details>
                )}
                {profile?.missingSkills.length ? (
                  <p className="mt-2 break-words leading-5">
                    Skills pendientes de asignar:{" "}
                    {profile.missingSkills.join(", ")}.
                  </p>
                ) : null}
                {profile && (
                  <details className="mt-2">
                    <summary className="min-h-11 cursor-pointer content-center rounded-sm focus-visible:outline-2 focus-visible:outline-duet-accent">
                      {profile.tools.length} herramientas del perfil
                    </summary>
                    <p className="mb-2 leading-5">
                      {profile.toolStatus === "not_checked"
                        ? "Herramientas sin comprobar."
                        : "Concesiones observadas; la ejecución requiere permisos y disponibilidad."}
                    </p>
                    <ul
                      aria-label={`Herramientas de ${roleName(role, report)}`}
                      className="max-h-48 space-y-1 overflow-y-auto break-all pl-4"
                    >
                      {profile.tools.map((tool) => (
                        <li key={tool.ref ?? tool.name}>
                          {tool.ref ?? tool.name}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                {profile?.requiredCapabilities.length ? (
                  <ul
                    aria-label={`Conectores de ${roleName(role, report)}`}
                    className="mt-2 space-y-1 leading-5"
                  >
                    {profile.requiredCapabilities.map((capability) => (
                      <li key={capability.capability}>
                        {(
                          {
                            blender: "Blender",
                            higgsfield: "Higgsfield",
                            "image-generation": "Generación de imágenes",
                          } as Record<string, string>
                        )[capability.capability] ?? capability.capability}
                        :{" "}
                        {capability.nativeConnector ===
                        "granted_requires_status_check"
                          ? "concedido; falta comprobar disponibilidad."
                          : "sin conector nativo configurado."}
                      </li>
                    ))}
                  </ul>
                ) : null}
                <p className="mt-1 leading-5">
                  Razonamiento:{" "}
                  {(
                    {
                      low: "bajo",
                      medium: "medio",
                      high: "alto",
                      xhigh: "extra alto",
                      max: "máximo",
                      ultra: "ultra",
                    } as Record<string, string>
                  )[config.effort] ?? config.effort}
                  .
                </p>
                <p className="mt-2 leading-5">
                  {stale ? "Configuración sin actualizar. " : ""}
                  {model?.status === "ready"
                    ? "Verificado en la última comprobación."
                    : model?.status === "unavailable"
                      ? "No disponible en la última comprobación."
                      : "Sin comprobación disponible."}
                </p>
                {model?.checkedAt ? (
                  <p className="mt-1 leading-5">
                    {observedDate(model.checkedAt)}
                  </p>
                ) : null}
              </details>
            </div>
          );
        })}
      </div>
      <p className="mt-4 text-xs leading-5 text-duet-ink-2">
        La comprobación de un modelo es histórica; no garantiza su
        disponibilidad actual.
        {report.checking ? " Hay una comprobación en curso." : ""}
      </p>
    </aside>
  );
}

function TaskDetails({ task }: { task: WorkflowDetail["tasks"][number] }) {
  return (
    <div className="space-y-3 text-sm leading-6 text-duet-ink-2">
      {task.reason ? (
        <p className="break-words">Motivo registrado: {task.reason}</p>
      ) : null}
      {task.dependsOn.length ? (
        <p>Depende de: {task.dependsOn.join(", ")}</p>
      ) : null}
      <p>Intentos: {task.attempt}</p>
      <div>
        <h5 className="font-medium text-duet-ink">Criterios de aceptación</h5>
        <ul className="list-disc space-y-1 pl-5">
          {[...new Set(task.acceptance)].map((criterion) => (
            <li key={criterion} className="break-words">
              {criterion}
            </li>
          ))}
        </ul>
      </div>
      {task.verdict ? (
        <div>
          <h5 className="font-medium text-duet-ink">
            Evaluación:{" "}
            {task.verdict.accepted ? "aceptada" : "requiere cambios"}
          </h5>
          <p className="whitespace-pre-wrap break-words">
            {task.verdict.feedback}
          </p>
        </div>
      ) : null}
      {task.outcome ? (
        <div>
          <h5 className="font-medium text-duet-ink">
            Resultado{task.status !== "completed" ? " provisional" : ""}
          </h5>
          <p className="whitespace-pre-wrap break-words">{task.outcome.text}</p>
          {task.outcome.evidence.length ? (
            <div className="mt-3">
              <h5 className="font-medium text-duet-ink">Evidencia</h5>
              <ul className="list-disc pl-5">
                {[...new Set(task.outcome.evidence)].map((item) => (
                  <li className="break-words" key={item}>
                    {item}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {task.outcome.artifacts.length ? (
            <div className="mt-3">
              <h5 className="font-medium text-duet-ink">Archivos generados</h5>
              <ul>
                {[...new Set(task.outcome.artifacts)].map((item) => (
                  <li className="break-all" key={item}>
                    {item}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {task.outcome.sources?.length ? (
            <div className="mt-3">
              <h5 className="font-medium text-duet-ink">Fuentes</h5>
              <ul>
                {Array.from(
                  new Map(
                    task.outcome.sources.map((source) => [source.url, source]),
                  ).values(),
                ).map((source) => (
                  <li key={source.url} className="break-words">
                    {source.title}: {source.url}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function WorkflowInspection({
  run,
  report,
  now,
}: {
  run: WorkflowSummary;
  report?: AgentModelsReport;
  now: number;
}) {
  const detail = useQuery(agentRunQuery(run.id));
  const stale = detail.isError || now - detail.dataUpdatedAt > 10_000;
  return (
    <div className="border-t border-duet-hair pb-5 pt-4">
      <p className="text-xs text-duet-ink-2">
        Creada {observedDate(run.createdAt)} · {run.botId}
      </p>
      <ol className="mt-3 divide-y divide-duet-hair">
        {run.tasks.map((task) => {
          const full = detail.data?.tasks.find((item) => item.id === task.id);
          const model = task.model ?? report?.agents[task.role]?.model;
          const wait = waitLabel(task, run.tasks, report);
          return (
            <li key={task.id} className="py-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-sm font-semibold">
                  <AgentRoleLabel role={task.role}>
                    {roleName(task.role, report)}
                  </AgentRoleLabel>
                </h4>
                <WorkBadge status={task.status} />
              </div>
              <p className="mt-1 break-words text-sm leading-6">
                {task.objective}
              </p>
              <p className="mt-1 break-all text-xs leading-5 text-duet-ink-2">
                {model ?? "Modelo sin datos"}
                {!task.model && model ? " · configurado" : ""}
              </p>
              {wait ? (
                <p className="mt-2 text-xs leading-5 text-duet-ink-2">{wait}</p>
              ) : null}
              {full ? (
                <details className="mt-2">
                  <summary className="min-h-11 cursor-pointer content-center rounded-sm text-sm text-duet-accent focus-visible:outline-2 focus-visible:outline-duet-accent">
                    Ver resultado y criterios
                  </summary>
                  <TaskDetails task={full} />
                </details>
              ) : null}
            </li>
          );
        })}
      </ol>
      {detail.isPending ? (
        <p role="status" className="text-sm text-duet-ink-2">
          Cargando resultados…
        </p>
      ) : null}
      {detail.isError ? (
        <div role="alert" className="text-sm text-destructive">
          No se pudo actualizar el detalle.{" "}
          {detail.data ? "Se conserva la última lectura." : ""}
          <Button variant="ghost" onClick={() => void detail.refetch()}>
            Reintentar detalle
          </Button>
        </div>
      ) : null}
      {detail.data && stale && !detail.isError ? (
        <p className="text-xs text-duet-ink-2">
          Detalle pendiente de actualización.
        </p>
      ) : null}
      {detail.data?.events.length ? (
        <details className="mt-2">
          <summary className="min-h-11 cursor-pointer content-center rounded-sm text-sm text-duet-ink-2 focus-visible:outline-2 focus-visible:outline-duet-accent">
            Registro de actividad ({detail.data.events.length})
          </summary>
          <ol
            className="max-h-64 space-y-3 overflow-y-auto py-2 text-xs leading-5 text-duet-ink-2"
            aria-label="Registro de actividad"
          >
            {detail.data.events
              .slice()
              .reverse()
              .map((event) => (
                <li key={`${event.at}-${event.taskId}-${event.type}`}>
                  <p>
                    {(
                      {
                        "agent.started": "Especialista iniciado",
                        "evaluation.accepted": "Resultado aceptado",
                        "evaluation.rejected": "Resultado rechazado",
                      } as Record<string, string>
                    )[event.type] ?? event.type}
                    {event.taskId ? ` · ${event.taskId}` : ""}
                  </p>
                  <p className="break-words">
                    {observedDate(event.at)}
                    {event.model ? ` · ${event.model}` : ""}
                  </p>
                </li>
              ))}
          </ol>
        </details>
      ) : null}
    </div>
  );
}

export function ActivityList({
  runs,
  renderDetail,
}: {
  runs: WorkflowSummary[];
  renderDetail: (run: WorkflowSummary) => React.ReactNode;
}) {
  const [filter, setFilter] = useState<"all" | "active" | "attention">("all");
  const [expanded, setExpanded] = useState<string | null>(null);
  const filters = [
    { id: "all", label: "Todas", count: runs.length },
    { id: "active", label: "En curso", count: runs.filter(active).length },
    {
      id: "attention",
      label: "Requieren atención",
      count: runs.filter(attention).length,
    },
  ] as const;
  const visible = runs
    .filter(
      (run) =>
        filter === "all" ||
        (filter === "active" ? active(run) : attention(run)),
    )
    .sort(
      (a, b) =>
        priority(a) - priority(b) || b.updatedAt.localeCompare(a.updatedAt),
    );
  return (
    <section aria-labelledby="agent-activity-title" className="min-w-0">
      <h2 id="agent-activity-title" className="text-base font-semibold">
        Tareas delegadas
      </h2>
      <fieldset
        className="my-4 flex flex-wrap gap-1"
        aria-label="Filtrar tareas"
      >
        {filters.map((item) => (
          <button
            key={item.id}
            type="button"
            aria-pressed={filter === item.id}
            onClick={() => setFilter(item.id)}
            className={cn(
              "min-h-11 rounded-lg px-3 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-duet-accent",
              filter === item.id
                ? "bg-duet-accent-soft text-duet-accent"
                : "text-duet-ink-2 hover:bg-duet-tile",
            )}
          >
            {item.label} <span className="ml-1 tabular-nums">{item.count}</span>
          </button>
        ))}
      </fieldset>
      {!runs.some(active) && filter === "all" ? (
        <p className="mb-4 text-sm leading-6 text-duet-ink-2">
          Sin tareas en curso. Las delegaciones aparecerán aquí cuando el
          orquestador las cree.
        </p>
      ) : null}
      {!visible.length ? (
        <p className="border-t border-duet-hair py-8 text-sm text-duet-ink-2">
          {runs.length
            ? "No hay tareas en este filtro."
            : "Aún no hay tareas delegadas."}
        </p>
      ) : (
        <div className="divide-y divide-duet-hair border-y border-duet-hair">
          {visible.map((run) => {
            const isOpen = expanded === run.id;
            const blocker = run.tasks.find(
              (task) => task.status === "waiting" || task.status === "failed",
            );
            const blockerMessage = blocker
              ? (waitLabel(blocker, run.tasks) ??
                `La tarea de ${roles[blocker.role].name.toLowerCase()} falló. Abre el detalle para consultar el motivo.`)
              : undefined;
            return (
              <article key={run.id} aria-label={run.objective}>
                <button
                  type="button"
                  aria-expanded={isOpen}
                  aria-controls={`workflow-${run.id}`}
                  onClick={() => setExpanded(isOpen ? null : run.id)}
                  className="w-full rounded-sm py-5 text-left focus-visible:outline-2 focus-visible:outline-duet-accent hover:bg-duet-tile/50"
                >
                  <span className="flex flex-wrap items-center justify-between gap-2">
                    <WorkBadge status={run.status} />
                    <span className="text-xs tabular-nums text-duet-ink-2">
                      {
                        run.tasks.filter((task) => task.status === "completed")
                          .length
                      }
                      /{run.tasks.length} tareas
                    </span>
                  </span>
                  <span
                    className={cn(
                      "mt-2 block break-words text-sm font-medium leading-6",
                      !isOpen && "line-clamp-2",
                    )}
                  >
                    {run.objective}
                  </span>
                  {blockerMessage ? (
                    <span className="mt-2 block text-sm leading-6 text-duet-ink">
                      {blockerMessage}
                    </span>
                  ) : null}
                  <span className="mt-2 flex items-center justify-between gap-3 text-xs text-duet-ink-2">
                    <span>Actualizada {observedDate(run.updatedAt)}</span>
                    <DuetIcon
                      name={isOpen ? "chevronLeft" : "chevronRight"}
                      size={16}
                    />
                  </span>
                </button>
                {isOpen ? (
                  <div id={`workflow-${run.id}`}>{renderDetail(run)}</div>
                ) : null}
              </article>
            );
          })}
        </div>
      )}
      <p className="mt-4 text-xs leading-5 text-duet-ink-2">
        Hasta 50 flujos recientes de tu cuenta. Los bloqueos aparecen primero.
        Las aprobaciones se resuelven en la conversación.
      </p>
    </section>
  );
}
