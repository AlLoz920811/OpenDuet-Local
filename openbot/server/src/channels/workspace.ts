import type { WorkQueue } from "../work/queue";

export const CONVERSATION_FOLDER_KIND = "channel.workspace";

export function conversationFolder(team: string, channelId: string) {
  const id = channelId.match(/^channel_([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i)?.[1];
  if (!id) throw new Error("Invalid conversation ID.");
  const label = Array.from(team.normalize("NFC").replace(/[^\p{L}\p{N} -]+/gu, " ")
    .replace(/\s+/g, " ").trim()).slice(0, 48).join("").trim() || "Equipo";
  return `${label}--${id}`;
}

export async function provisionConversationFolders(
  queue: WorkQueue, owner: string,
  ensure: (botId: string, path: string, ownerUserId?: string) => Promise<unknown>,
) {
  const kind = CONVERSATION_FOLDER_KIND;
  const jobs = await queue.claim({ kind, owner, limit: 8, leaseMs: 120_000, maxAttempts: 25 });
  await Promise.all(jobs.map(async ({ key, payload, attempts }) => {
    try {
      const { botId, team, channelId, ownerUserId } = payload;
      if (typeof botId !== "string" || typeof team !== "string" || typeof channelId !== "string")
        throw new Error("Invalid conversation workspace job.");
      await ensure(botId, conversationFolder(team, channelId), typeof ownerUserId === "string" ? ownerUserId : undefined);
      await queue.finish({ kind, key, owner });
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Workspace unavailable.";
      await queue.release({ kind, key, owner, reason, delayMs: Math.min(60_000, 1000 * 2 ** attempts) });
      console.error("Conversation workspace provisioning failed.", key, reason);
    }
  }));
}
