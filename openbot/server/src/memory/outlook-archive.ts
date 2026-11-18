import { randomUUID } from "node:crypto";
import type {
  OutlookAccount,
  OutlookTablePage,
} from "@openbot/shared/outlook-table";
import {
  and,
  asc,
  count,
  eq,
  exists,
  gte,
  inArray,
  isNull,
  lt,
  lte,
  ne,
  sql,
} from "drizzle-orm";
import type { Database } from "../db/client";
import {
  memorySources,
  outlookMemoryArchives as archives,
  outlookMemoryMessages as messages,
  personalMemories,
} from "../db/schema/memory";
import {
  isOutlookInboxTool,
  OUTLOOK_LIST_MESSAGES,
  type OutlookArchivePage,
} from "../plugins/outlook-rest";
import { MemoryNotFoundError, MemoryRefusedError } from "./types";

const PAGE_SIZE = 25;
const TABLE_PAGE_SIZE = 5;
const outlookRefs = {
  work: `microsoft-outlook/${OUTLOOK_LIST_MESSAGES}`,
  personal: `microsoft-outlook-personal/${OUTLOOK_LIST_MESSAGES}`,
} satisfies Record<OutlookAccount, string>;
const summary = {
  memoryId: archives.memoryId,
  state: archives.state,
  importedCount: archives.importedCount,
  error: archives.error,
};
export type OutlookArchiveJob = typeof archives.$inferSelect;

export function createOutlookArchiveStore(database: Database) {
  const visible = (ownerUserId: string) =>
    and(
      eq(personalMemories.ownerUserId, ownerUserId),
      isNull(personalMemories.deletedAt),
    );
  const eligible = (memoryId: string, ownerUserId: string) =>
    and(eq(personalMemories.id, memoryId), visible(ownerUserId));
  const activeSource = (sourceId: string) =>
    database
      .select({ id: memorySources.id })
      .from(memorySources)
      .where(
        and(eq(memorySources.id, sourceId), eq(memorySources.enabled, true)),
      );

  return {
    async source(ownerUserId: string, memoryId: string) {
      const [row] = await database
        .select({
          source: memorySources,
          formedBy: personalMemories.formedBy,
          externalId: personalMemories.externalId,
        })
        .from(personalMemories)
        .innerJoin(
          memorySources,
          eq(memorySources.id, personalMemories.sourceId),
        )
        .where(eligible(memoryId, ownerUserId));
      if (!row) throw new MemoryNotFoundError();
      if (
        !row.source.enabled ||
        row.formedBy !== "import" ||
        row.externalId !== "record:0" ||
        !isOutlookInboxTool(row.source.toolRef)
      )
        throw new MemoryRefusedError(
          "Activa la fuente de Outlook para importar el buzón.",
        );
      return row.source;
    },
    async start(ownerUserId: string, memoryId: string, sourceId: string) {
      return database.transaction(async (tx) => {
        const [row] = await tx
          .select({ id: personalMemories.id })
          .from(personalMemories)
          .where(
            and(
              eligible(memoryId, ownerUserId),
              eq(personalMemories.sourceId, sourceId),
              exists(activeSource(sourceId)),
            ),
          )
          .for("update");
        if (!row) throw new MemoryNotFoundError();
        await tx
          .insert(archives)
          .values({ memoryId, sourceId, state: "importing" })
          .onConflictDoUpdate({
            target: archives.memoryId,
            set: {
              state: "importing",
              cursor: sql`case when ${archives.state} = 'complete' then null else ${archives.cursor} end`,
              lease: null,
              attempts: 0,
              error: null,
              nextAttemptAt: new Date(),
            },
            setWhere: ne(archives.state, "importing"),
          });
      });
    },
    async list(ownerUserId: string) {
      return database
        .select(summary)
        .from(archives)
        .innerJoin(personalMemories, eq(personalMemories.id, archives.memoryId))
        .where(visible(ownerUserId));
    },
    async table(
      ownerUserId: string,
      filters: {
        account?: OutlookAccount;
        from?: Date;
        before?: Date;
        page: number;
      },
    ): Promise<OutlookTablePage> {
      return database.transaction(
        async (tx) => {
          const ownedArchives = await tx
            .select({
              memoryId: archives.memoryId,
              ref: memorySources.toolRef,
              state: archives.state,
            })
            .from(archives)
            .innerJoin(
              personalMemories,
              eq(personalMemories.id, archives.memoryId),
            )
            .innerJoin(memorySources, eq(memorySources.id, archives.sourceId))
            .where(
              and(
                visible(ownerUserId),
                eq(memorySources.ownerUserId, ownerUserId),
                inArray(memorySources.toolRef, Object.values(outlookRefs)),
              ),
            );
          const byId = new Map(
            ownedArchives.map(
              ({ memoryId, ref }) =>
                [
                  memoryId,
                  ref === outlookRefs.work ? "work" : "personal",
                ] as const,
            ),
          );
          const status = ownedArchives.map(({ memoryId, state }) => ({
            account: byId.get(memoryId)!,
            state,
          }));
          const matching = ownedArchives
            .filter(
              ({ memoryId }) =>
                !filters.account || byId.get(memoryId) === filters.account,
            )
            .map(({ memoryId }) => memoryId);
          const base = { archives: status, pageSize: TABLE_PAGE_SIZE };
          if (!matching.length)
            return { ...base, page: 1, total: 0, messages: [] };

          const where = and(
            inArray(messages.memoryId, matching),
            filters.from ? gte(messages.receivedAt, filters.from) : undefined,
            filters.before
              ? lt(messages.receivedAt, filters.before)
              : undefined,
          );
          const [tally] = await tx
            .select({ total: count() })
            .from(messages)
            .where(where);
          const total = tally?.total ?? 0;
          const page = Math.min(
            filters.page,
            Math.max(1, Math.ceil(total / TABLE_PAGE_SIZE)),
          );
          const rows = await tx
            .select({
              memoryId: messages.memoryId,
              id: messages.messageId,
              subject: sql<string | null>`${messages.message}->>'subject'`,
              senderName: sql<
                string | null
              >`${messages.message}#>>'{from,emailAddress,name}'`,
              senderAddress: sql<
                string | null
              >`${messages.message}#>>'{from,emailAddress,address}'`,
              receivedAt: messages.receivedAt,
              webLink: sql<string | null>`${messages.message}->>'webLink'`,
            })
            .from(messages)
            .where(where)
            .orderBy(
              sql`${messages.receivedAt} desc nulls last`,
              asc(messages.memoryId),
              asc(messages.messageId),
            )
            .offset((page - 1) * TABLE_PAGE_SIZE)
            .limit(TABLE_PAGE_SIZE);
          return {
            ...base,
            page,
            total,
            messages: rows.map(({ memoryId, id, receivedAt, ...row }) => ({
              ...row,
              account: byId.get(memoryId)!,
              id: `${memoryId}:${id}`,
              memoryId,
              messageId: id,
              receivedAt: receivedAt?.toISOString() ?? null,
            })),
          };
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
    },
    async message(ownerUserId: string, memoryId: string, messageId: string) {
      const [row] = await database
        .select({ source: memorySources })
        .from(messages)
        .innerJoin(archives, eq(archives.memoryId, messages.memoryId))
        .innerJoin(personalMemories, eq(personalMemories.id, archives.memoryId))
        .innerJoin(memorySources, eq(memorySources.id, archives.sourceId))
        .where(
          and(
            eligible(memoryId, ownerUserId),
            eq(messages.messageId, messageId),
            eq(memorySources.ownerUserId, ownerUserId),
            inArray(memorySources.toolRef, Object.values(outlookRefs)),
          ),
        );
      if (!row) throw new MemoryNotFoundError();
      return row.source;
    },
    async page(ownerUserId: string, memoryId: string, requestedPage: number) {
      const [archive] = await database
        .select(summary)
        .from(archives)
        .innerJoin(personalMemories, eq(personalMemories.id, archives.memoryId))
        .where(eligible(memoryId, ownerUserId));
      if (!archive) throw new MemoryNotFoundError();
      const page = Math.min(
        requestedPage,
        Math.max(1, Math.ceil(archive.importedCount / PAGE_SIZE)),
      );
      const rows = await database
        .select({ message: messages.message })
        .from(messages)
        .where(eq(messages.memoryId, memoryId))
        .orderBy(
          sql`${messages.receivedAt} desc nulls last`,
          asc(messages.messageId),
        )
        .offset((page - 1) * PAGE_SIZE)
        .limit(PAGE_SIZE);
      return {
        ...archive,
        page,
        pageSize: PAGE_SIZE,
        messages: rows.map((row) => row.message),
      };
    },
    async due() {
      return database
        .select({ memoryId: archives.memoryId, source: memorySources })
        .from(archives)
        .innerJoin(memorySources, eq(memorySources.id, archives.sourceId))
        .where(
          and(
            eq(archives.state, "importing"),
            eq(memorySources.enabled, true),
            lte(archives.nextAttemptAt, new Date()),
          ),
        )
        .orderBy(asc(archives.nextAttemptAt))
        .limit(2);
    },
    async claim(memoryId: string, sourceId: string) {
      const now = new Date();
      const [job] = await database
        .update(archives)
        .set({
          lease: randomUUID(),
          nextAttemptAt: new Date(now.getTime() + 90_000),
        })
        .where(
          and(
            eq(archives.memoryId, memoryId),
            eq(archives.sourceId, sourceId),
            eq(archives.state, "importing"),
            lte(archives.nextAttemptAt, now),
            exists(activeSource(sourceId)),
          ),
        )
        .returning();
      return job;
    },
    async savePage(job: OutlookArchiveJob, page: OutlookArchivePage) {
      const { lease } = job;
      if (!lease) return;
      await database.transaction(async (tx) => {
        const [current] = await tx
          .update(archives)
          .set({
            cursor: page.cursor,
            state: page.cursor === null ? "complete" : "importing",
            nextAttemptAt: new Date(),
            lease: null,
            attempts: 0,
            error: null,
          })
          .where(
            and(
              eq(archives.memoryId, job.memoryId),
              eq(archives.lease, lease),
              exists(activeSource(job.sourceId)),
            ),
          )
          .returning({ memoryId: archives.memoryId });
        if (!current) return;
        const unique = new Map(
          page.messages.map((message) => [message.id, message]),
        );
        if (!unique.size) return;
        await tx
          .insert(messages)
          .values(
            [...unique.values()].map((message) => {
              const received = Date.parse(message.receivedDateTime ?? "");
              return {
                memoryId: current.memoryId,
                messageId: message.id,
                receivedAt: Number.isFinite(received)
                  ? new Date(received)
                  : null,
                message,
              };
            }),
          )
          .onConflictDoUpdate({
            target: [messages.memoryId, messages.messageId],
            set: {
              message: sql`excluded.message`,
              receivedAt: sql`excluded.received_at`,
            },
          });
        const [total] = await tx
          .select({ count: count() })
          .from(messages)
          .where(eq(messages.memoryId, current.memoryId));
        await tx
          .update(archives)
          .set({ importedCount: total?.count ?? 0 })
          .where(eq(archives.memoryId, current.memoryId));
      });
    },
    async fail(job: OutlookArchiveJob, error: string, retryAt?: Date) {
      if (!job.lease) return;
      await database
        .update(archives)
        .set({
          state: retryAt ? "importing" : "error",
          nextAttemptAt: retryAt ?? new Date(),
          lease: null,
          attempts: job.attempts + 1,
          error,
        })
        .where(
          and(
            eq(archives.memoryId, job.memoryId),
            eq(archives.lease, job.lease),
          ),
        );
    },
  };
}
