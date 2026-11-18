import type { Message } from "@ag-ui/core";
import { authKeys, type AuthenticatedUser } from "../auth/queries";
import { queryClient } from "../../query-client";

// A tab-local correction of a confirmed reply, only when the authorized history still has its exact prefix.
const KEY = "openbot:finished-text:v1";
const MAX_CHARS = 128 * 1024;
const TTL = 30 * 60_000;
type Entry = {
  owner: string;
  thread: string;
  agent: string;
  prompt: string;
  id: string;
  text: string;
  at: number;
};

export function replyOwner() {
  return (
    queryClient.getQueryData<AuthenticatedUser | null>(authKeys.currentUser())
      ?.id || null
  );
}

function entries(): Entry[] {
  const raw: unknown = JSON.parse(window.sessionStorage.getItem(KEY) ?? "[]");
  if (!Array.isArray(raw)) return [];
  const valid = raw.filter(
    (e): e is Entry =>
      e &&
      typeof e.at === "number" &&
      e.at > Date.now() - TTL &&
      ["owner", "thread", "agent", "prompt", "id", "text"].every(
        (k) => typeof e[k] === "string",
      ),
  );
  if (valid.length !== raw.length) {
    if (valid.length) window.sessionStorage.setItem(KEY, JSON.stringify(valid));
    else window.sessionStorage.removeItem(KEY);
  }
  return valid;
}

export function rememberFinishedReply(entry: Omit<Entry, "at">) {
  if (
    !entry.owner ||
    !entry.text ||
    entry.text.length > MAX_CHARS ||
    entry.owner !== replyOwner()
  )
    return;
  try {
    const rows = entries().filter(
      (row) =>
        !(
          row.owner === entry.owner &&
          row.thread === entry.thread &&
          row.agent === entry.agent &&
          row.prompt === entry.prompt &&
          row.id === entry.id
        ),
    );
    rows.unshift({ ...entry, at: Date.now() });
    rows.splice(32);
    let value = JSON.stringify(rows);
    while (rows.length && value.length > MAX_CHARS) {
      rows.pop();
      value = JSON.stringify(rows);
    }
    window.sessionStorage.setItem(KEY, value);
  } catch {
    // Private browsing and a full session store still leave the live conversation usable.
  }
}

export function finishStoredPrefixes(
  owner: string | null,
  thread: string,
  agent: string,
  messages: Message[],
): Message[] {
  if (!owner || owner !== replyOwner()) return messages;
  try {
    const rows = entries().filter(
      (row) =>
        row.owner === owner && row.thread === thread && row.agent === agent,
    );
    if (!rows.length) return messages;
    let prompt = "";
    return messages.map((message) => {
      if (message.role === "user") prompt = message.id;
      if (
        message.role !== "assistant" ||
        message.toolCalls?.length ||
        typeof message.content !== "string" ||
        !message.content
      )
        return message;
      const row = rows.find(
        (entry) => entry.prompt === prompt && entry.id === message.id,
      );
      if (
        !row ||
        !row.text.startsWith(message.content) ||
        row.text === message.content
      )
        return message;
      return { ...message, content: row.text };
    });
  } catch {
    return messages;
  }
}

export function longerStoredReply(local: Message, stored?: Message): boolean {
  return (
    local.role === "assistant" &&
    stored?.role === "assistant" &&
    local.id === stored.id &&
    !local.toolCalls?.length &&
    !stored.toolCalls?.length &&
    typeof local.content === "string" &&
    typeof stored.content === "string" &&
    local.content.length > 0 &&
    stored.content.length > local.content.length &&
    stored.content.startsWith(local.content)
  );
}
