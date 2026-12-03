import type { RunAgentInput } from "@ag-ui/client";
import { and, eq, inArray, lte } from "drizzle-orm";
import type { AgentActor } from "../agents/profile-types";
import type {
  AgentChannel,
  ChannelStore,
  ChannelSummary,
} from "../channels/routes";
import type { Database } from "../db/client";
import { openDuetSavedLinks } from "../db/schema";
import {
  extractSavedLinks,
  formatSavedLinks,
  type SavedLink,
  savedLinkQuery,
  type SourceMessage,
} from "./saved-links";

export type RecallSavedLink = (
  botId: string,
  input: RunAgentInput,
  signal?: AbortSignal,
) => Promise<string | undefined>;

export function createSavedLinkIndex(deps: {
  database: Database;
  channels: Pick<ChannelStore, "list" | "get">;
  history: (
    threadId: string,
    userId: string,
  ) => Promise<{ messages: SourceMessage[] }>;
}) {
  const active = new Map<string, Promise<SavedLink[]>>();
  const belongs = (channel: AgentChannel, botId: string) =>
    channel.active &&
    channel.agentIds.length === 1 &&
    channel.agentIds[0] === botId;

  async function refresh(
    actor: AgentActor,
    botId: string,
    channel: AgentChannel,
  ) {
    const sourceAt = channel.lastMessageAt;
    if (!sourceAt || !belongs(channel, botId)) return [];
    const key = JSON.stringify([
      actor.id,
      botId,
      channel.id,
      channel.lastMessageAt,
    ]);
    const pending = active.get(key);
    if (pending) return pending;
    const scan = (async () => {
      const { messages } = await deps.history(channel.threadId, actor.id);
      const links = extractSavedLinks(messages, botId);
      const current = await deps.channels.get(actor, channel.id);
      if (
        !current ||
        current.threadId !== channel.threadId ||
        !belongs(current, botId)
      )
        return [];
      const snapshot = {
        ownerUserId: actor.id,
        channelId: channel.id,
        botId,
        threadId: channel.threadId,
        sourceAt,
        indexedAt: new Date(),
        links,
      };
      await deps.database
        .insert(openDuetSavedLinks)
        .values(snapshot)
        .onConflictDoUpdate({
          target: [
            openDuetSavedLinks.ownerUserId,
            openDuetSavedLinks.channelId,
            openDuetSavedLinks.botId,
          ],
          set: snapshot,
          setWhere: lte(openDuetSavedLinks.sourceAt, snapshot.sourceAt),
        });
      return links;
    })();
    active.set(key, scan);
    try {
      return await scan;
    } finally {
      if (active.get(key) === scan) active.delete(key);
    }
  }

  return {
    async note(
      actor: AgentActor,
      botId: string,
      channelId: string,
      text: string,
    ) {
      if (botId !== "openduet" || !/\]\(|https?:\/\//i.test(text)) return;
      const channel = await deps.channels.get(actor, channelId);
      if (channel) await refresh(actor, botId, channel);
    },
    forActor(actor: AgentActor): RecallSavedLink {
      return async (botId, input, signal) => {
        const query = savedLinkQuery(input);
        if (botId !== "openduet" || !query) return;
        const candidates: ChannelSummary[] = [];
        let cursor: string | undefined;
        let currentChannelId: string | undefined;
        for (let page = 0; page < 3; page++) {
          signal?.throwIfAborted();
          const result = await deps.channels.list(actor, { cursor, limit: 50 });
          for (const channel of result.channels) {
            if (!belongs(channel, botId)) continue;
            if (channel.threadId === input.threadId)
              currentChannelId = channel.id;
            else if (channel.lastMessageAt) candidates.push(channel);
          }
          if (!result.nextCursor) break;
          cursor = result.nextCursor;
        }
        const sources = new Map<
          string,
          { channelId: string; links: SavedLink[] }
        >();
        if (candidates.length) {
          const cached = await deps.database
            .select()
            .from(openDuetSavedLinks)
            .where(
              and(
                eq(openDuetSavedLinks.ownerUserId, actor.id),
                eq(openDuetSavedLinks.botId, botId),
                inArray(
                  openDuetSavedLinks.channelId,
                  candidates.map((channel) => channel.id),
                ),
              ),
            );
          const byChannel = new Map(cached.map((row) => [row.channelId, row]));
          const stale = candidates.filter((channel) => {
            const row = byChannel.get(channel.id);
            if (row?.threadId !== channel.threadId) return true;
            sources.set(channel.id, row);
            return (
              row.sourceAt.getTime() <
                (channel.lastMessageAt?.getTime() ?? 0) ||
              (!row.links.length &&
                row.indexedAt.getTime() < Date.now() - 5 * 60_000)
            );
          });
          // Read older, unindexed chats in small batches so a cold lookup does not scan the workspace.
          for (let start = 0; start < Math.min(stale.length, 24); start += 4) {
            signal?.throwIfAborted();
            const results = await Promise.allSettled(
              stale.slice(start, start + 4).map(async (channel) => {
                const links = await refresh(actor, botId, channel);
                return { channelId: channel.id, links };
              }),
            );
            for (const result of results)
              if (result.status === "fulfilled")
                sources.set(result.value.channelId, result.value);
            if (formatSavedLinks(query, [...sources.values()]) && start >= 4)
              break;
          }
        }
        signal?.throwIfAborted();
        const current = extractSavedLinks(input.messages, botId);
        if (currentChannelId && current.length)
          sources.set(currentChannelId, {
            channelId: currentChannelId,
            links: current,
          });
        const answer = formatSavedLinks(query, [...sources.values()]);
        return (
          answer ??
          "No encontré un enlace guardado que coincida en las conversaciones revisadas. Dime el nombre exacto con el que lo guardamos."
        );
      };
    },
  };
}
