import type { Message } from "@ag-ui/core";

export const USER_STOP_ACTIVITY = "openbot:user-stopped-turn";
export const USER_STOP_REPLY = "Detuve la respuesta. Dime cómo quieres continuar.";

// Store only turn anchors in this tab. The acknowledgement belongs to the transcript, not the model input.
export function readStoppedTurns(channelId: string): Set<string | null> {
  try {
    const ids: unknown = JSON.parse(sessionStorage.getItem(`${USER_STOP_ACTIVITY}:${channelId}`) ?? "[]");
    if (Array.isArray(ids)) return new Set(ids.filter((id) => typeof id === "string"));
  } catch { /* The live chat still works when storage is unavailable. */ }
  return new Set();
}

export function rememberStoppedTurn(channelId: string, turns: ReadonlySet<string | null>, id: string | null) {
  const next = new Set(turns).add(id);
  try {
    sessionStorage.setItem(`${USER_STOP_ACTIVITY}:${channelId}`, JSON.stringify([...next].filter((id) => id !== null)));
  } catch { /* Keep the in-memory markers. */ }
  return next;
}

export function withStoppedTurns(messages: Message[], turns: ReadonlySet<string | null>): Message[] {
  if (!turns.size) return messages;
  const result: Message[] = [];
  let prompt: string | null = null;
  const closeTurn = () => {
    if (turns.has(prompt)) result.push({
      id: `${USER_STOP_ACTIVITY}:${prompt ?? "before-history"}`,
      role: "activity", activityType: USER_STOP_ACTIVITY, content: {},
    });
  };
  for (const message of messages) {
    if (message.role === "user") {
      closeTurn();
      prompt = message.id;
    }
    result.push(message);
  }
  closeTurn();
  return result;
}

/**
 * What a transcript shows while a brand-new channel is still joining.
 *
 * NOT DECIDED ON `messages.length`: the runtime replaces its messages wholesale, so the seed would
 * be dropped on the first assistant token with the person's own turn already gone. A role rather
 * than an id, because the agent's copy and the restored copy each mint their own.
 */
export function transcriptMessages(
  messages: readonly Message[],
  seed: Message | null,
): readonly Message[] {
  if (seed === null) {
    return messages;
  }
  if (messages.some((message) => message.role === "user")) {
    return messages;
  }
  return [seed, ...messages];
}

/** The person's message, in the shape the transcript and the agent both take. */
export function seedMessage(text: string, id: string): Message {
  return { id, role: "user", content: text };
}

/**
 * The message a channel was created by, waiting for the screen that will send it.
 *
 * A module-level map rather than router state because `HistoryState` is an empty interface and
 * typing a value into it means augmenting `@tanstack/history`, which is not a dependency of this
 * app. It also earns something router state would not give: taking is destructive, so a component
 * that mounts twice cannot send the same message twice.
 *
 * Deliberately not persisted. A reload finds nothing here, which is correct, by then the message
 * is in the thread and arrives through the normal replay.
 */
const firstMessages = new Map<string, string>();

export function stashFirstMessage(channelId: string, text: string): void {
  firstMessages.set(channelId, text);
}

/** Read the pending first message and forget it. Null for a channel opened any other way. */
export function takeFirstMessage(channelId: string): string | null {
  const text = firstMessages.get(channelId) ?? null;
  firstMessages.delete(channelId);
  return text;
}
