import type { WorkflowActivity } from "@openbot/shared/multiagent-observability";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { z } from "zod";
import { AgentChatBubble } from "./chat-speaker";
import { client } from "@/lib/client";
import { asText } from "@/lib/plugins/tool-result";
import { chatToolPlan, taskProgress } from "@/lib/plugins/chat-activity";
import { ToolInvocation } from "./tool-invocation";
import { TimelineRow } from "./conversation-timeline";
import { CostHistory, CreativeComparison, ReceiptWidget, ScheduleDetails, ScoutQueue, WorkflowTracker } from "./workflow-widgets";

import { useConversation } from "@/lib/copilot/conversation";
import { roleName } from "@/lib/plugins/agent-names";

export function AgentProgressBubble({
  role,
  children,
}: {
  role?: string;
  children: ReactNode;
}) {
  return <AgentChatBubble role={role}>{children}</AgentChatBubble>;
}

const workflowReference = z.object({ id: z.string().uuid() });
const workflowArguments = z.object({
  workflowId: z.string().uuid().optional(),
  tasks: z
    .array(z.object({ role: z.string() }))
    .max(8)
    .optional(),
});
function parse(value: string | undefined): unknown {
  if (!value) return null;
  try {
    return JSON.parse(asText(value));
  } catch {
    return null;
  }
}

function delegationPlan(roles: string[], name: string): string {
  const specialists = [...new Set(roles.map(roleName))];
  if (!specialists.length && name === "research_public_question")
    specialists.push("Investigador");
  return specialists.length
    ? "Voy a repartir la tarea entre " +
        new Intl.ListFormat("es").format(specialists) +
        "."
    : "Voy a pedir apoyo a los especialistas y reunir sus resultados.";
}

export function plannedDelegation(args: string, name: string): string {
  return delegationPlan(
    workflowArguments
      .safeParse(parse(args))
      .data?.tasks?.map(({ role }) => role) ?? [],
    name,
  );
}

type TaskActivity = WorkflowActivity["tasks"][number];
type TaskCall = TaskActivity["calls"][number];

function deliveryMedia(task: TaskActivity, call: TaskCall): TaskCall["media"] {
  const media = call.media;
  // The Artista's original flow saves an attachment after the provider reports success.
  if (media?.kind !== "image" || media.phase || task.id !== "creative_image" || call.id !== "submit") return media;
  const local = /\((\/api\/attachments\/[a-f\d-]{36})\)/i.exec(task.resultSummary ?? "")?.[1];
  if (task.status === "completed") return local && task.evaluation === "accepted"
    ? { kind: "image", phase: "ready", assets: [{ url: local }] }
    : media;
  if (task.status === "failed" || task.status === "cancelled")
    return { kind: "image", phase: task.status, assets: [] };
  if (task.status === "waiting" && call.state !== "executing")
    return { kind: "image", phase: "waiting", assets: [] };
  const checking = task.status === "reviewing" || task.calls.some(entry => entry.name === "save_generated_image") ||
    media.assets.some(asset => asset.url);
  return { kind: "image", phase: checking ? "verifying" : "processing", assets: [] };
}

const rolePlans: Record<string, string> = {
  architect: "Voy a revisar el diseño.",
  developer: "Voy a trabajar en el código.",
  researcher: "Voy a buscar y contrastar información.",
  geospatial: "Voy a revisar la información del lugar.",
  azure: "Voy a revisar la infraestructura en la nube.",
  operator: "Voy a realizar la operación solicitada.",
  visual: "Voy a revisar la pantalla.",
  memory: "Voy a consultar la memoria.",
  productivity: "Voy a revisar la información de trabajo.",
  director: "Voy a definir el enfoque creativo.",
  guionista: "Voy a preparar el guion.",
  artista: "Voy a preparar la propuesta visual.",
  tecnico_render: "Voy a exportar la escena y comprobar el video.",
  modelador: "Voy a trabajar en la escena 3D.",
  animador: "Voy a preparar la animación.",
  optimizador: "Voy a revisar qué puedo optimizar.",
  programador: "Voy a preparar la implementación.",
  disenador: "Voy a preparar el diseño.",
  auditor: "Voy a comprobar los criterios.",
  publicador: "Voy a preparar la publicación.",
  auxiliar: "Voy a resolver la parte que me asignaron.",
};

function specialistUpdates(task: TaskActivity) {
  const plan = taskProgress(task.objective, task.role) ??
    (task.requiredTools.length
      ? chatToolPlan(task.requiredTools)
      : rolePlans[task.role] ?? "Voy a resolver la parte que me asignaron.");
  const outcome =
    task.status === "waiting"
      ? "Dejé esta parte en pausa hasta poder continuar."
      : task.status === "cancelled"
        ? "Me detuve antes de terminar."
        : task.status === "reviewing" ||
            task.status === "completed" ||
            task.evaluation
          ? "Entregué mi parte para que el orquestador pueda revisarla."
          : task.status === "failed"
            ? "No pude completar la tarea."
            : undefined;
  const evaluation = task.evaluation === "accepted"
    ? "Comprobé el resultado y lo devolví al orquestador."
    : task.evaluation === "rejected"
      ? "Revisé el resultado y encontré puntos por resolver."
      : task.status === "reviewing"
        ? "Estoy comprobando si el resultado cumple lo pedido."
        : undefined;
  return { plan, outcome, evaluation };
}

function SpecialistProgress({
  task,
  plan,
  outcome,
  evaluation, workflowId, mediaOnly,
}: {
  task: TaskActivity;
  plan?: string;
  outcome?: string;
  evaluation?: string;
  workflowId: string;
  mediaOnly?: boolean;
}) {
  if (!plan && !outcome && !evaluation && !task.calls.length) return null;
  const row = (kind: string, call?: string) => JSON.stringify(["specialist", workflowId, task.id, kind, call]);
  return (
    <section className="space-y-2" aria-label={roleName(task.role)}>
      {plan && !mediaOnly ? <TimelineRow id={row("plan")}><AgentProgressBubble role={task.role}>{plan}</AgentProgressBubble></TimelineRow> : null}
      {task.calls.length ? (
        <ul className="space-y-1">
          {task.calls.filter(call => !mediaOnly || call.media).map((call) => (
            <li key={call.id} className="empty:hidden">
              <ToolInvocation name={call.name} role={task.role} state={call.state} media={deliveryMedia(task, call)} quote={call.quote}
                activityId={row("tool", call.id)} showActivity={!mediaOnly}
                statusBase={"/api/multi-agent/media-status/workflow/"+encodeURIComponent(workflowId)+"/"+encodeURIComponent(call.id)+"/{job}"} />
              {!mediaOnly && call.widget && <TimelineRow id={row("receipt", call.id)}>
                <ReceiptWidget widget={call.widget} receipt={{ workflowId, callId: call.id }} />
              </TimelineRow>}
            </li>
          ))}
        </ul>
      ) : null}
      {outcome && !mediaOnly ? (
        <TimelineRow id={row("outcome", outcome)}><AgentProgressBubble role={task.role}>
          {outcome}
        </AgentProgressBubble></TimelineRow>
      ) : null}
      {evaluation && !mediaOnly ? <TimelineRow id={row("evaluation", evaluation)}><AgentProgressBubble role="evaluator">{evaluation}</AgentProgressBubble></TimelineRow> : null}
    </section>
  );
}

export function DelegationProgress({
  args,
  result,
  toolCallId,
  active,
  announce,
  name,
  toolRow, mediaOnly = false,
}: {
  args: string;
  result?: string;
  toolCallId: string;
  active: boolean;
  announce: boolean;
  name: string;
  toolRow: ReactNode;
  mediaOnly?: boolean;
}) {
  const response = workflowReference.safeParse(parse(result));
  const plan = workflowArguments.safeParse(parse(args));
  const id = response.data?.id ?? plan.data?.workflowId;
  const thread = useConversation()?.threadId;
  const activity = useQuery({
    meta: { progressThread: thread },
    queryKey: [
      "conversation-workflow-activity",
      id ? "workflow" : "call",
      id ?? toolCallId,
    ],
    enabled: Boolean(id || active || mediaOnly),
    queryFn: ({ signal }) =>
      client<WorkflowActivity | null>(
        `/api/multi-agent/activity/${id ? encodeURIComponent(id) : `by-call/${encodeURIComponent(toolCallId)}`}`,
        "activity",
        { signal },
      ),
    retry: false,
    staleTime: 5_000,
    refetchInterval: ({ state }) => {
      const current = state.data?.status;
      return ((current === undefined && active) ||
          current === "pending" ||
          current === "running" || (current === "waiting" && !mediaOnly)) &&
        state.status !== "error"
        ? 1_500
        : false;
    },
  }).data;
  const roles = (activity?.tasks ?? plan.data?.tasks ?? []).map(
    ({ role }) => role,
  );
  const announced = new Set<string>();
  const calls = activity?.tasks.flatMap(task => task.calls) ?? [];
  const widgets = calls.flatMap(call => call.widget ? [call.widget] : []);
  const media = activity?.tasks.flatMap(task => task.calls.flatMap(call => {
    const preview = deliveryMedia(task, call);
    return preview ? [preview] : [];
  })) ?? [];
  function once(role: string, text: string | undefined) {
    if (!text) return undefined;
    const key = JSON.stringify([role, text]);
    if (announced.has(key)) return undefined;
    announced.add(key);
    return text;
  }
  return (
    <div className="space-y-3">
      {announce && !mediaOnly ? (
        <AgentProgressBubble>{delegationPlan(roles, name)}</AgentProgressBubble>
      ) : null}
      {activity?.tasks.filter((task) => mediaOnly ? task.calls.some(call=>call.media) : task.started || task.calls.length).map((task) => {
        const update = specialistUpdates(task);
        return <SpecialistProgress
          key={task.id}
          task={task}
          workflowId={activity.id}
          mediaOnly={mediaOnly}
          plan={once(task.role, update.plan)}
          outcome={once(task.role, update.outcome)}
          evaluation={once("evaluator", update.evaluation)}
        />;
      })}
      {activity && <>
        {activity.tasks.length > 0 && <TimelineRow id={`workflow:${activity.id}:status`}><WorkflowTracker activity={activity} /></TimelineRow>}
        {mediaOnly && activity.tasks.flatMap(task => task.calls.map(call => call.widget && (
          <TimelineRow key={JSON.stringify([task.id, call.id])} id={JSON.stringify(["specialist", activity.id, task.id, "receipt", call.id])}>
            <ReceiptWidget widget={call.widget} receipt={{ workflowId: activity.id, callId: call.id }} />
          </TimelineRow>
        )))}
        {widgets.filter(widget => widget.kind === "costs").length > 1 &&
          <TimelineRow id={`workflow:${activity.id}:costs`}><CostHistory widgets={widgets} /></TimelineRow>}
        {activity.scout && <TimelineRow id={`workflow:${activity.id}:scout`}><ScoutQueue id={activity.id} entries={activity.scout} /></TimelineRow>}
        {activity.scheduleFields && <TimelineRow id={`workflow:${activity.id}:schedule`}><ScheduleDetails id={activity.id} fields={activity.scheduleFields} /></TimelineRow>}
        {media.some(group => group.assets.some(asset => asset.url)) &&
          <TimelineRow id={`workflow:${activity.id}:comparison`}><CreativeComparison id={activity.id} media={media} /></TimelineRow>}
      </>}
      {!mediaOnly && toolRow}
    </div>
  );
}
