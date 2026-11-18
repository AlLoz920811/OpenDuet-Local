import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentChannel } from "../channels/queries";
import { tryClient } from "../client";

// Retain the old key so the server can adopt existing /bot history in place.
export function botThreadKey(agentId: string): string {
  return `openbot.bot-thread.${agentId}`;
}

function remembered(agentId: string): string | undefined {
  try {
    return window.localStorage.getItem(botThreadKey(agentId)) ?? undefined;
  } catch {
    return undefined;
  }
}

function remember(agentId: string, threadId: string) {
  try {
    window.localStorage.setItem(botThreadKey(agentId), threadId);
  } catch {
    // The channel remains durable even if this browser cannot remember it.
  }
}

export async function openBotConversation(
  agentId: string,
  threadId?: string,
): Promise<AgentChannel> {
  const response = await tryClient(
    `/api/bot-chat/${encodeURIComponent(agentId)}`,
    {
      method: "POST",
      body: threadId ? { threadId } : {},
    },
  );
  if (!response.ok)
    throw new Error(
      "No se pudo abrir la conversación. Tu historial sigue guardado. Inténtalo de nuevo.",
    );
  const body = (await response.json()) as { channel?: AgentChannel };
  const channel = body.channel;
  if (
    !channel ||
    typeof channel.id !== "string" ||
    typeof channel.threadId !== "string" ||
    !Array.isArray(channel.agentIds) ||
    channel.agentIds.length !== 1 ||
    channel.agentIds[0] !== agentId
  )
    throw new Error("No se pudo verificar la conversación de este asistente.");
  return channel;
}

/** /bot uses the same owned channel, approvals and resumed stream as normal chat. */
export function useBotThread(agentId: string) {
  const [channel, setChannel] = useState<AgentChannel>();
  const [pending, setPending] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const revision = useRef(0);

  const open = useCallback(
    async (fresh = false) => {
      const request = ++revision.current;
      setPending(true);
      setError(null);
      try {
        const next = await openBotConversation(
          agentId,
          fresh ? undefined : remembered(agentId),
        );
        if (request !== revision.current) return;
        remember(agentId, next.threadId);
        setChannel(next);
      } catch (failure) {
        if (request !== revision.current) return;
        setError(
          failure instanceof Error
            ? failure.message
            : "No se pudo abrir la conversación.",
        );
      } finally {
        if (request === revision.current) setPending(false);
      }
    },
    [agentId],
  );

  useEffect(() => {
    let current = true;
    setChannel(undefined);
    // React's development remount must not create two empty conversations.
    queueMicrotask(() => {
      if (current) void open();
    });
    return () => {
      current = false;
      revision.current += 1;
    };
  }, [open]);

  return {
    channel,
    threadId: channel?.threadId,
    pending,
    error,
    retry: () => void open(),
    startNew: () => void open(true),
  };
}
