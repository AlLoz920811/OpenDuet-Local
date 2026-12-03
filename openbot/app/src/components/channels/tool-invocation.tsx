import { useCallback, useState, type ReactNode } from "react";
import type { CreativeMedia } from "@openbot/shared/creative-media";
import { AgentChatBubble } from "./chat-speaker";
import { TimelineRow } from "./conversation-timeline";
import { useConversation } from "@/lib/copilot/conversation";
import { chatMediaStatus, CreativeMediaCard } from "./creative-media-card";
import { DuetIcon } from "@/components/duet/icons";
import { chatToolName } from "@/lib/plugins/chat-activity";

export type InvocationState =
  | "pending"
  | "executing"
  | "completed"
  | "waiting"
  | "uncertain"
  | "failed"
  | "reused";

const statusLabels: Record<InvocationState, string> = {
  pending: "Tengo preparada la herramienta",
  executing: "Ok, voy a usar la herramienta",
  completed: "¡Listo! Terminé de usar la herramienta",
  waiting: "Espero tu aprobación para usar la herramienta",
  uncertain: "Aún no puedo confirmar el resultado de la herramienta",
  failed: "Tuve un problema al usar la herramienta",
  reused: "Reutilicé el resultado de la herramienta",
};

export function ToolInvocation({
  name,
  state,
  role,
  media,
  statusBase,
  callId,
  activityId,
  showActivity = true,
  quote,
  children,
}: {
  name: string;
  state: InvocationState;
  role?: string;
  media?: CreativeMedia;
  quote?: boolean;
  callId?: string;
  activityId?: string;
  showActivity?: boolean;
  statusBase?: string;
  children?: ReactNode;
}) {
  const chat = useConversation();
  const [phases, setPhases] = useState<Record<string, InvocationState>>({});
  const updatePhase = useCallback((key: string, phase: InvocationState) => {
    setPhases((old) => (old[key] === phase ? old : { ...old, [key]: phase }));
  }, []);
  const jobs =
    media?.assets.map(
      (asset) =>
        phases[asset.id ?? asset.statusUrl ?? asset.url ?? ""] ??
        (asset.failed ? "failed" : asset.url ? "completed" : "executing"),
    ) ?? [];
  const shown =
    state === "completed" && jobs.length
      ? jobs.includes("failed")
        ? "failed"
        : jobs.includes("executing")
          ? "executing"
          : jobs.includes("uncertain")
            ? "uncertain"
            : state
      : state;
  const tool = quote ? "Estimador de costes de generación" : chatToolName(name);
  const direct =
    chat?.threadId && callId
      ? chatMediaStatus(chat.threadId, callId, chat.authorRole)
      : undefined;
  const activity = showActivity && (
    <div className="space-y-2">
      <AgentChatBubble role={role} toolState={shown === "executing" ? "invoked" : shown}>
        <p className="flex min-w-0 items-baseline gap-2 text-white" aria-live="polite" aria-atomic="true">
          <span aria-hidden className="shrink-0 self-start mt-1">
            <DuetIcon name="wrench" size={14} />
          </span>
          <span className="min-w-0 break-words">
            {statusLabels[shown]} «{tool}».
          </span>
        </p>
      </AgentChatBubble>
      {children}
    </div>
  );
  return (
    <>
      {showActivity && (activityId ? <TimelineRow id={activityId}>{activity}</TimelineRow> : activity)}
      {media && (
        <TimelineRow id={JSON.stringify(["media", activityId ?? callId])} tail="media">
          <CreativeMediaCard
            media={media}
            state={state}
            statusBase={statusBase ?? direct}
            onPhase={updatePhase}
          />
        </TimelineRow>
      )}
    </>
  );
}
