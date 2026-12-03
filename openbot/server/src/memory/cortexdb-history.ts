import { createHash } from "node:crypto";
import { z } from "zod";
import { textOf } from "../agents/message-text";
import { memoryOptOut } from "./memory-intent";

export const historyDocumentPrefix = "zz-openduet-thread-";
const origin = "openduet-thread-history";
const chunkSize = 2_800;
const documentTitle = "Historial de OpenDuet";

export type HistorySource = { thread: string; channel: string };
type HistoryMessage = { id: string; role: string; content?: unknown };
type HistoryChunk = { id: string; content: string };
type HistoryHit = { id: string; thread: string; channel: string; excerpt: string };

export function historyChunks(owner: string, source: HistorySource, messages: HistoryMessage[]) {
  const chunks: string[] = [];
  let chunk = "";
  let optedOut = false;
  for (const message of messages) {
    if (message.role !== "user" && message.role !== "assistant") continue;
    if (message.id.startsWith("openbot:") || message.id.startsWith("openduet:")) continue;
    const text = textOf(message.content).trim();
    if (message.role === "user") optedOut = memoryOptOut(text);
    if (optedOut) continue;
    if (!text) continue;
    const speaker = message.role === "user" ? "Persona" : "OpenDuet";
    const line = `${speaker} [${message.id}]: ${text}`;
    if (chunk && chunk.length + line.length + 1 > chunkSize) {
      chunks.push(chunk);
      chunk = "";
    }
    if (line.length > chunkSize) {
      for (let start = 0; start < line.length; start += chunkSize - 200) {
        chunks.push(line.slice(start, start + chunkSize));
        if (start + chunkSize >= line.length) break;
      }
    } else {
      chunk = chunk ? chunk + "\n" + line : line;
    }
  }
  if (chunk) chunks.push(chunk);
  return chunks.map((content, index): HistoryChunk => ({
    id: historyDocumentPrefix + createHash("sha256")
      .update(JSON.stringify([owner, source.thread, index, content])).digest("hex"),
    content,
  }));
}

const documentHeader = z.object({ id: z.string(), title: z.string().optional() });
const lookup = z.object({ knowledge: documentHeader.nullish(), knowledges: z.array(documentHeader).nullish() });
const historyRecord = z.object({
  id: z.string(), collection: z.string(), content: z.string(),
  metadata: z.record(z.string(), z.string()).nullish(),
});
const searchResults = z.object({
  results: z.array(z.object({
    knowledge_id: z.string(),
    snippet: z.string().nullish(),
    metadata: z.record(z.string(), z.string()).nullish(),
  })).nullish(),
});

export function createCortexHistory(config: {
  owner: string;
  bot: string;
  collection: string;
  read: (tool: "knowledge_get" | "knowledge_search", args: object, signal?: AbortSignal) => Promise<unknown>;
  write: (tool: "knowledge_save" | "knowledge_update" | "knowledge_delete", args: object) => Promise<unknown>;
}) {
  const { owner, bot, collection, read, write } = config;
  const documentArgs = (id: string) => ({ knowledge_id: id });
  async function existing(ids: string[]) {
    const found = new Map<string, string | undefined>();
    for (let offset = 0; offset < ids.length; offset += 30) {
      const result = lookup.parse(await read("knowledge_get", { knowledge_ids: ids.slice(offset, offset + 30) }));
      for (const doc of result.knowledges ?? (result.knowledge ? [result.knowledge] : []))
        found.set(doc.id, doc.title);
    }
    return found;
  }
  return {
    owner,
    bot,
    async sync(source: HistorySource, desired: HistoryChunk[], previous: string[]) {
      const keep = new Set(desired.map(({ id }) => id));
      const obsolete = previous.filter(id => id.startsWith(historyDocumentPrefix) && !keep.has(id));
      const stored = await existing([...new Set([...keep, ...obsolete])]);
      for (const chunk of desired) {
        if (stored.get(chunk.id) === documentTitle) continue;
        const operation = stored.has(chunk.id) ? "knowledge_update" : "knowledge_save";
        const receipt = z.object({ knowledge: z.object({ id: z.string(), collection: z.string() }) })
          .parse(await write(operation, {
            ...documentArgs(chunk.id),
            collection,
            title: documentTitle,
            content: chunk.content,
            review_status: "accepted",
            metadata: { origin, openduet_history_owner: owner, openduet_history_thread: source.thread,
              openduet_history_channel: source.channel, openduet_history_bot: bot },
          }));
        if (receipt.knowledge.id !== chunk.id || receipt.knowledge.collection !== collection)
          throw new Error("CortexDB did not confirm the history document");
      }
      for (const id of obsolete) {
        if (stored.has(id)) z.object({ deleted: z.literal(true) }).parse(
          await write("knowledge_delete", documentArgs(id)),
        );
      }
    },
    async search(queries: string[], signal?: AbortSignal) {
      const hits = new Map<string, HistoryHit>();
      const results = await Promise.all(queries.map(async query => {
        const result = searchResults.parse(await read("knowledge_search", {
          collection, query, retrieval_mode: "lexical", disable_graph: true, top_k: 30,
        }, signal));
        return result.results ?? [];
      }));
      for (const row of results.flat()) {
        const meta = row.metadata;
        if (!row.knowledge_id.startsWith(historyDocumentPrefix) || meta?.origin !== origin ||
            meta.openduet_history_owner !== owner || meta.openduet_history_bot !== bot ||
            !meta.openduet_history_thread || !meta.openduet_history_channel || !row.snippet?.trim()) continue;
        if (!hits.has(row.knowledge_id)) hits.set(row.knowledge_id, {
          id: row.knowledge_id,
          thread: meta.openduet_history_thread,
          channel: meta.openduet_history_channel,
          excerpt: row.snippet.slice(0, 1_400),
        });
      }
      return [...hits.values()];
    },
    async excerpts(hits: HistoryHit[]) {
      if (!hits.length) return [];
      const result = z.object({
        knowledge: historyRecord.nullish(),
        knowledges: z.array(historyRecord).nullish(),
      }).parse(await read("knowledge_get", { knowledge_ids: hits.map(hit => hit.id) }));
      const records = new Map(
        (result.knowledges ?? (result.knowledge ? [result.knowledge] : []))
          .map(record => [record.id, record]),
      );
      return hits.flatMap(hit => {
        const record = records.get(hit.id);
        const meta = record?.metadata;
        if (record?.collection !== collection || meta?.origin !== origin ||
            meta.openduet_history_owner !== owner || meta.openduet_history_bot !== bot ||
            meta.openduet_history_thread !== hit.thread || meta.openduet_history_channel !== hit.channel) return [];
        return [{ ...hit, excerpt: record.content.slice(0, chunkSize) }];
      });
    },
  };
}

export type CortexHistory = ReturnType<typeof createCortexHistory>;
