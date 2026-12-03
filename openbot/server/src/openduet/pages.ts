import { createHash } from "node:crypto";
import type { PageTheme } from "@openbot/shared/page-look";
import { sanitizeThumbnail } from "@openbot/shared/thumbnail";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { and, eq } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import type { AuditInitiator } from "../audit";
import type { AppVariables } from "../auth/guards";
import type { Database } from "../db/client";
import { openduetPages, type StoredPageContent } from "../db/schema/openduet";
import { REFUSAL_MARKER } from "../plugins/tools";
import { ownTitle, type PageBlock, type PageContent, type PageKind, type PageSlide } from "./page-content";

/** How many of a page's blocks a card's preview needs. More would only be cut off. */
export const PREVIEW_BLOCKS = 4;

/** A saved page's metadata and card preview. */
export type PageSummary = {
  id: string;
  botId: string;
  kind: PageKind;
  title: string;
  summary: string | null;
  thumbnail?: string | null;
  theme?: PageTheme;
  createdAt: string;
  updatedAt: string;
  /** How many slides a deck has. Zero for a page. */
  slideCount: number;
  /** What a card draws: a page's first blocks, or one slide of a deck (see `previewOf`). */
  preview: { title?: string; blocks: PageBlock[] };
};

/** A page whole, for the viewer. */
export type PageRecord = PageSummary & {
  content: PageContent;
  /** Identifies persisted checklist addresses, independently of checkbox-state changes. */
  checklistRevision: string;
};

export class PageNotFoundError extends Error {
  constructor() {
    super("Couldn't find that page.");
    this.name = "PageNotFoundError";
  }
}

export class ChecklistRevisionConflictError extends Error {
  constructor() {
    super("This page changed. Refresh it before checking that item again.");
    this.name = "ChecklistRevisionConflictError";
  }
}

type Row = typeof openduetPages.$inferSelect;

/**
 * What a card previews. A page shows its first blocks. A deck shows its first slide with a chart,
 * since the chart is what a deck's thumbnail is recognised by, and its first slide when it has none.
 * Worked out from the stored content on every read, so a deck saved before this rule previews the
 * same way.
 */
export function previewOf(content: PageContent): PageSummary["preview"] {
  if ("blocks" in content)
    return { blocks: content.blocks.slice(0, PREVIEW_BLOCKS) };
  const shown: PageSlide | undefined =
    content.slides.find((slide) =>
      slide.blocks.some((block) => block.type === "bars"),
    ) ?? content.slides[0];
  // A thumbnail is the deck's face: a continuation slide shows under its own title.
  return shown
    ? { title: ownTitle(shown.title), blocks: shown.blocks }
    : { blocks: [] };
}

function summaryOf(row: Row): PageSummary {
  const slides = "slides" in row.content ? row.content.slides : [];
  return {
    id: row.id,
    botId: row.botId,
    kind: row.kind,
    title: row.title,
    summary: row.summary,
    thumbnail: sanitizeThumbnail(row.thumbnail),
    theme: row.theme,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    slideCount: slides.length,
    preview: previewOf(row.content),
  };
}

/**
 * Saved revision tokens identify checklist positions. For older content, hash its full structure
 * before client filtering, excluding only checkbox states so independent legacy checks still work.
 */
function checklistRevision(content: StoredPageContent): string {
  if (content._checklistRevision) return content._checklistRevision;
  const blocks = (values: PageBlock[]) =>
    values.map((block) =>
      block?.type === "checklist"
        ? {
            ...block,
            items: block.items.map((item) => ({ ...item, checked: false })),
          }
        : block,
    );
  const addressed =
    "blocks" in content
      ? { ...content, blocks: blocks(content.blocks) }
      : {
          ...content,
          slides: content.slides.map((slide) => ({
            ...slide,
            blocks: blocks(slide.blocks),
          })),
        };
  return createHash("sha256").update(JSON.stringify(addressed)).digest("hex");
}

function recordOf(row: Row): PageRecord {
  const { _checklistRevision: _privateRevision, ...content } = row.content;
  return {
    ...summaryOf(row),
    content,
    checklistRevision: checklistRevision(row.content),
  };
}

export type PageStore = ReturnType<typeof createPageStore>;

/** Every read and write is the owner's: another person's page is the same as no page. */
export function createPageStore(
  database: Database,
  options: { now?: () => Date } = {},
) {
  const now = options.now ?? (() => new Date());
  // updatedAt is also the revision token: even same-clock writes must invalidate an older read.
  const after = (previous: Date) =>
    new Date(Math.max(now().getTime(), previous.getTime() + 1));
  const owned = (owner: string, id: string) =>
    and(eq(openduetPages.ownerUserId, owner), eq(openduetPages.id, id));
  return {
    /** Lock the page while updating one checkbox, so two tabs cannot overwrite each other. */
    async check(
      owner: string,
      id: string,
      change: {
        block: number;
        slide?: number;
        item: string;
        checked: boolean;
        expectedChecklistRevision?: string;
      },
    ): Promise<PageRecord> {
      return database.transaction(async (transaction) => {
        const [row] = await transaction
          .select()
          .from(openduetPages)
          .where(owned(owner, id))
          .for("update");
        if (!row) throw new PageNotFoundError();
        if (change.expectedChecklistRevision !== checklistRevision(row.content))
          throw new ChecklistRevisionConflictError();
        const content = row.content;
        const blocks =
          "blocks" in content
            ? content.blocks
            : change.slide === undefined
              ? []
              : (content.slides[change.slide]?.blocks ?? []);
        const block = blocks[change.block];
        const item =
          block?.type === "checklist"
            ? block.items.find((item) => item.id === change.item)
            : undefined;
        if (!item) throw new PageNotFoundError();
        item.checked = change.checked;
        const [updated] = await transaction
          .update(openduetPages)
          .set({ content, updatedAt: after(row.updatedAt) })
          .where(owned(owner, id))
          .returning();
        if (!updated) throw new PageNotFoundError();
        return recordOf(updated);
      });
    },
    async delete(owner: string, id: string): Promise<void> {
      const rows = await database
        .delete(openduetPages)
        .where(owned(owner, id))
        .returning({ id: openduetPages.id });
      if (!rows.length) throw new PageNotFoundError();
    },
    async get(owner: string, id: string): Promise<PageRecord> {
      const [row] = await database
        .select()
        .from(openduetPages)
        .where(owned(owner, id))
        .limit(1);
      if (!row) throw new PageNotFoundError();
      return recordOf(row);
    },
  };
}

/** Existing pages can still be read by the owner's agents. */
export function readPageTool(
  get: (id: string) => Promise<PageRecord>,
  initiator: AuditInitiator,
): GrantedTool {
  const parameters = z.object({ id: z.string().min(1).max(64) }).strict();
  return {
    name: "read_page",
    ref: "openduet/read_page",
    initiator,
    description: "Read an existing saved page belonging to the person by its id.",
    parameters,
    async execute(args) {
      const parsed = parameters.safeParse(args);
      if (!parsed.success) return `${REFUSAL_MARKER} Give the page id.`;
      try {
        return JSON.stringify(await get(parsed.data.id));
      } catch (error) {
        if (error instanceof PageNotFoundError)
          return `${REFUSAL_MARKER} Couldn't find that page.`;
        throw error;
      }
    },
  };
}

/** Owner-scoped access to saved pages linked from historical conversations. */
export function createPageRoutes(
  store: PageStore,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", requireUser);
  routes.onError((error, context) => {
    if (error instanceof PageNotFoundError)
      return context.json({ error: error.message }, 404);
    if (error instanceof ChecklistRevisionConflictError)
      return context.json({ error: error.message }, 409);
    console.error(
      JSON.stringify({
        type: "openduet-pages-route-error",
        error: error.name,
        context: { route: context.req.path },
        timestamp: new Date().toISOString(),
      }),
    );
    return context.json({ error: "Couldn't load your pages. Try again." }, 503);
  });
  routes.get("/:id", async (context) =>
    context.json({
      page: await store.get(context.var.actor.id, context.req.param("id")),
    }),
  );
  routes.patch("/:id/checklist", async (context) => {
    const body = await context.req.json().catch(() => null);
    const parsed = z
      .object({
        block: z.number().int().min(0),
        slide: z.number().int().min(0).optional(),
        item: z.string().min(1).max(64),
        checked: z.boolean(),
        expectedChecklistRevision: z.string().max(64).optional(),
      })
      .strict()
      .safeParse(body);
    if (!parsed.success)
      return context.json(
        { error: "Choose a checklist item and its checked state." },
        400,
      );
    return context.json({
      page: await store.check(
        context.var.actor.id,
        context.req.param("id"),
        parsed.data,
      ),
    });
  });
  routes.delete("/:id", async (context) => {
    await store.delete(context.var.actor.id, context.req.param("id"));
    return context.body(null, 204);
  });
  return routes;
}
