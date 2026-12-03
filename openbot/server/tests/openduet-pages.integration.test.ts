import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import type { AuthenticatedActor } from "../src/auth/guards";
import { createDatabase } from "../src/db/client";
import { agents, users } from "../src/db/schema/core";
import { openduetPages } from "../src/db/schema/openduet";
import type { PageBlock } from "../src/openduet/page-content";
import {
  createPageRoutes,
  createPageStore,
  PageNotFoundError,
  type PageRecord,
  readPageTool,
} from "../src/openduet/pages";
import { createOpenDuetTools } from "../src/openduet/wiring";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `pages-${randomUUID()}`;
const owner = `${prefix}-owner`;
const other = `${prefix}-other`;
const bot = `${prefix}-bot`;

const clock = new Date("2026-10-22T09:00:00Z");
const store = createPageStore(database, { now: () => clock });

type Fixture = {
  id?: string;
  kind: PageRecord["kind"];
  title: string;
  theme?: PageRecord["theme"];
  thumbnail?: string;
  blocks?: PageBlock[];
  slides?: Extract<PageRecord["content"], { slides: unknown }>["slides"];
};

async function seedPage(ownerId: string, botId: string, fixture: Fixture) {
  const id = fixture.id ?? randomUUID();
  const content = fixture.slides
    ? { slides: fixture.slides }
    : { blocks: (fixture.blocks ?? []).map(block =>
        block.type === "checklist" ? {
          ...block, items: block.items.map(item => ({ ...item, checked: item.checked ?? false })),
        } : block) };
  const fields = {
    kind: fixture.kind,
    title: fixture.title,
    theme: fixture.theme ?? "classic",
    thumbnail: fixture.thumbnail ?? null,
    content: { ...content, _checklistRevision: randomUUID() },
    updatedAt: clock,
  };
  if (fixture.id) {
    await database.update(openduetPages).set(fields)
      .where(eq(openduetPages.id, id));
  } else {
    await database.insert(openduetPages).values({ id, ownerUserId: ownerId, botId, ...fields });
  }
  return store.get(ownerId, id);
}

/** Signs the request in as whoever the `x-person` header names, as the real guard would. */
const routes = createPageRoutes(store, async (context, next) => {
  context.set("actor", {
    id: context.req.header("x-person") ?? owner,
  } as AuthenticatedActor);
  await next();
});
const as = (person: string, path: string) =>
  routes.request(path, { headers: { "x-person": person } });

const input = (value: unknown) => value as Fixture;

beforeAll(async () => {
  await database.insert(users).values([
    { id: owner, email: `${owner}@example.test` },
    { id: other, email: `${other}@example.test` },
  ]);
  await database
    .insert(agents)
    .values({ id: bot, name: "OpenDuet", type: "built_in", configuration: {} });
});
afterAll(async () => {
  await database.delete(users).where(inArray(users.id, [owner, other]));
  await database.delete(agents).where(inArray(agents.id, [bot]));
  await database.$client.close();
});

test("the gallery endpoint is absent and saved pages are owner scoped", async () => {
  const page = await seedPage(owner, bot, { kind: "page", title: "Saved page", blocks: [] });
  expect((await as(owner, "/")).status).toBe(404);
  const live = await as(owner, "/" + page.id);
  expect(live.status).toBe(200);
  expect(await live.json()).toMatchObject({ page: { id: page.id, title: "Saved page" } });
  expect((await as(other, "/" + page.id)).status).toBe(404);
  const tools = createOpenDuetTools({ database, pages: store,
    directChannel: async () => ({ id: "", threadId: "" }) })(owner, bot, { kind: "person" });
  expect(tools.some(tool => tool.name === "make_page")).toBe(false);
  expect(tools.some(tool => tool.name === "read_page")).toBe(true);
});

test("the table refuses a kind the app cannot draw, past the parser", async () => {
  const refusal = await database
    .insert(openduetPages)
    .values({
      id: randomUUID(),
      ownerUserId: owner,
      botId: bot,
      kind: "video" as never,
      title: "x",
      content: { blocks: [] },
    })
    .then(
      () => null,
      (error: unknown) => error,
    );
  expect(refusal).toBeTruthy();
});

test("page kinds, themes and safe thumbnails survive storage; unsafe SVG is dropped", async () => {
  const thumbnail =
    '<svg viewBox="0 0 320 180"><text x="10" y="40" fill="var(--duet-ink)">$528K</text></svg>';
  const saved = await seedPage(
    owner,
    bot,
    input({
      kind: "dashboard",
      theme: "ocean",
      title: "Wholesale",
      thumbnail,
      blocks: [{ type: "text", text: "Orders grew" }],
    }),
  );
  const loaded = await store.get(owner, saved.id);
  expect(loaded.kind).toBe("dashboard");
  expect(loaded.theme).toBe("ocean");
  expect(loaded.thumbnail).toBe(thumbnail);
  const unsafe = await seedPage(
    owner,
    bot,
    input({
      kind: "design",
      title: "Kiln",
      thumbnail: "<svg><foreignObject/></svg>",
      blocks: [{ type: "text", text: "Repair plan" }],
    }),
  );
  expect(unsafe.thumbnail).toBeNull();
});

test("checklist updates survive reload and concurrent tabs without overwriting other items", async () => {
  const saved = await seedPage(
    owner,
    bot,
    input({
      kind: "doc",
      theme: "earth",
      title: "Kiln repair",
      blocks: [
        {
          type: "checklist",
          items: [
            { id: "coils", text: "Check coils" },
            { id: "power", text: "Check power" },
          ],
        },
      ],
    }),
  );
  const check = (item: string) =>
    routes.request(`/${saved.id}/checklist`, {
      method: "PATCH",
      headers: { "x-person": owner, "content-type": "application/json" },
      body: JSON.stringify({
        block: 0,
        item,
        checked: true,
        expectedChecklistRevision: saved.checklistRevision,
      }),
    });
  const results = await Promise.all([check("coils"), check("power")]);
  expect(results.map((result) => result.status)).toEqual([200, 200]);
  const loaded = await createPageStore(database).get(owner, saved.id);
  expect(loaded.checklistRevision).toBe(saved.checklistRevision);
  expect("blocks" in loaded.content && loaded.content.blocks[0]).toEqual({
    type: "checklist",
    items: [
      { id: "coils", text: "Check coils", checked: true },
      { id: "power", text: "Check power", checked: true },
    ],
  });
  const forbidden = await routes.request(`/${saved.id}/checklist`, {
    method: "PATCH",
    headers: { "x-person": other, "content-type": "application/json" },
    body: JSON.stringify({
      block: 0,
      item: "coils",
      checked: false,
      expectedChecklistRevision: saved.checklistRevision,
    }),
  });
  expect(forbidden.status).toBe(404);
  const malformed = await routes.request(`/${saved.id}/checklist`, {
    method: "PATCH",
    headers: { "x-person": owner, "content-type": "application/json" },
    body: JSON.stringify({ block: -1, item: "coils", checked: true }),
  });
  expect(malformed.status).toBe(400);
});

const checklistInput = (checked: boolean) => {
  const parsed = input({
    kind: "doc",
    title: "Repair plan",
    blocks: [
      {
        type: "checklist",
        items: [
          { id: "coils", text: "Check coils", checked },
          { id: "power", text: "Check power", checked: true },
        ],
      },
    ],
  });
  if (!parsed.blocks) throw new Error("Expected checklist blocks.");
  return { ...parsed, blocks: parsed.blocks };
};
const revisionOf = (page: PageRecord) => ({
  id: page.id,
  expectedUpdatedAt: page.updatedAt,
  kind: page.kind,
  title: "Revised repair plan",
  ...page.content,
});

test("deletion of a saved page remains owner scoped", async () => {
  const page = await seedPage(
    owner,
    bot,
    input({
      kind: "design-system",
      title: "Studio",
      blocks: [{ type: "text", text: "The brand" }],
    }),
  );
  expect(
    (
      await routes.request(`/${page.id}`, {
        method: "DELETE",
        headers: { "x-person": other },
      })
    ).status,
  ).toBe(404);
  expect(
    (
      await routes.request(`/${page.id}`, {
        method: "DELETE",
        headers: { "x-person": owner },
      })
    ).status,
  ).toBe(204);
  await expect(store.get(owner, page.id)).rejects.toBeInstanceOf(
    PageNotFoundError,
  );
});

for (const arrangement of ["page blocks", "slide blocks", "slides"] as const) {
  test(`checklist address revision refuses reordered ${arrangement} with duplicate item IDs`, async () => {
    const checklist = (text: string) =>
      ({
        type: "checklist",
        items: [{ id: "done", text, checked: false }],
      }) satisfies PageBlock;
    const blocks = [checklist("Inspect coils"), checklist("Order filters")];
    const content =
      arrangement === "page blocks"
        ? { blocks }
        : {
            slides:
              arrangement === "slides"
                ? blocks.map((block, index) => ({
                    title: `Step ${index + 1}`,
                    blocks: [block],
                  }))
                : [{ title: "Repair", blocks }],
          };
    const saved = await seedPage(
      owner,
      bot,
      input({
        kind: arrangement === "page blocks" ? "page" : "slides",
        title: "Repair",
        ...content,
      }),
    );
    const captured = {
      block: 0,
      ...(arrangement === "page blocks" ? {} : { slide: 0 }),
      item: "done",
      checked: true,
      expectedChecklistRevision: saved.checklistRevision,
    };
    const reordered = structuredClone(saved.content);
    if ("blocks" in reordered) reordered.blocks.reverse();
    else if (arrangement === "slides") reordered.slides.reverse();
    else reordered.slides[0]?.blocks.reverse();
    const revised = await seedPage(
      owner,
      bot,
      input({
        ...revisionOf(saved),
        ...reordered,
      }),
    );
    const patch = (change: typeof captured) =>
      routes.request(`/${saved.id}/checklist`, {
        method: "PATCH",
        headers: { "x-person": owner, "content-type": "application/json" },
        body: JSON.stringify(change),
      });
    const refusal = await patch(captured);
    expect(refusal.status).toBe(409);
    expect(await refusal.json()).toEqual({
      error: "This page changed. Refresh it before checking that item again.",
    });
    expect((await store.get(owner, saved.id)).content).toEqual(revised.content);
    expect(revised.checklistRevision).not.toBe(saved.checklistRevision);
    // Read the revised page, then explicitly click the intended item in its new position.
    const refreshed = (await (await as(owner, `/${saved.id}`)).json()) as {
      page: PageRecord;
    };
    for (const checked of [true, false]) {
      const result = await patch({
        ...captured,
        block: arrangement === "slides" ? 0 : 1,
        ...(arrangement === "slides" ? { slide: 1 } : {}),
        checked,
        expectedChecklistRevision: refreshed.page.checklistRevision,
      });
      expect(result.status).toBe(200);
      const updated = (await result.json()) as { page: PageRecord };
      const storedBlocks =
        "blocks" in updated.page.content
          ? updated.page.content.blocks
          : updated.page.content.slides.flatMap((slide) => slide.blocks);
      expect(storedBlocks).toEqual([
        checklist("Order filters"),
        {
          type: "checklist",
          items: [{ id: "done", text: "Inspect coils", checked }],
        },
      ]);
      expect(updated.page.checklistRevision).toBe(
        refreshed.page.checklistRevision,
      );
    }
  });
}

test("checklist address revision requires the rendered token before changing an item", async () => {
  const saved = await seedPage(owner, bot, checklistInput(false));
  const refusal = await routes.request(`/${saved.id}/checklist`, {
    method: "PATCH",
    headers: { "x-person": owner, "content-type": "application/json" },
    body: JSON.stringify({ block: 0, item: "coils", checked: true }),
  });
  expect(refusal.status).toBe(409);
  expect((await store.get(owner, saved.id)).content).toEqual(saved.content);
});

for (const kind of ["page", "slides"] as const) {
  test(`checklist address revision includes unsupported persisted ${kind} blocks`, async () => {
    const saved = await seedPage(owner, bot, checklistInput(false));
    const checklist = checklistInput(false).blocks[0];
    const content = (note: string) => {
      const blocks = [{ type: "future-block", note }, checklist];
      return kind === "slides"
        ? { slides: [{ title: "Repair", blocks }] }
        : { blocks };
    };
    const persist = (note: string) =>
      database
        .update(openduetPages)
        .set({
          kind,
          content: sql`${JSON.stringify(content(note))}::text::jsonb`,
        })
        .where(eq(openduetPages.id, saved.id));
    // Emulate content saved by a newer server whose block this client cannot draw.
    await persist("Original context");
    const original = await store.get(owner, saved.id);
    const target = {
      block: 1,
      ...(kind === "slides" ? { slide: 0 } : {}),
      item: "coils",
      checked: true,
      expectedChecklistRevision: original.checklistRevision,
    };
    const checked = await store.check(owner, saved.id, target);
    expect(checked.checklistRevision).toBe(original.checklistRevision);
    // This persisted fixture intentionally includes a block outside the current schema.
    const checkedBlocks: unknown[] | undefined =
      "blocks" in checked.content
        ? checked.content.blocks
        : checked.content.slides[0]?.blocks;
    expect(checkedBlocks?.[0]).toEqual({
      type: "future-block",
      note: "Original context",
    });
    // Even an unsupported block participates in the opaque token before rendering filters it.
    await persist("Changed context");
    const current = await store.get(owner, saved.id);
    expect(current.checklistRevision).not.toBe(original.checklistRevision);
    await expect(store.check(owner, saved.id, target)).rejects.toMatchObject({
      name: "ChecklistRevisionConflictError",
    });
    expect((await store.get(owner, saved.id)).content).toEqual(current.content);
  });
}

for (const kind of ["page", "slides"] as const) {
  test(`checklist address revision refuses ${kind} swaps differing only in checkbox state`, async () => {
    const checklist = (checked: boolean) =>
      ({
        type: "checklist",
        items: [{ id: "done", text: "Shared task", checked }],
      }) satisfies PageBlock;
    const content = (swapped: boolean) => {
      const blocks = [checklist(swapped), checklist(!swapped)];
      return kind === "slides"
        ? {
            slides: blocks.map((block) => ({
              title: "Repair",
              blocks: [block],
            })),
          }
        : { blocks };
    };
    const saved = await seedPage(
      owner,
      bot,
      input({ kind, title: "Repair", ...content(false) }),
    );
    const revised = await seedPage(
      owner,
      bot,
      input({ ...revisionOf(saved), ...content(true) }),
    );
    const refusal = await routes.request(`/${saved.id}/checklist`, {
      method: "PATCH",
      headers: { "x-person": owner, "content-type": "application/json" },
      body: JSON.stringify({
        block: 0,
        ...(kind === "slides" ? { slide: 0 } : {}),
        item: "done",
        checked: true,
        expectedChecklistRevision: saved.checklistRevision,
      }),
    });
    expect(refusal.status).toBe(409);
    expect((await store.get(owner, saved.id)).content).toEqual(revised.content);
    expect(revised.checklistRevision).not.toBe(saved.checklistRevision);
  });
}

test("historical checklist data excludes its private metadata when read", async () => {
  const saved = await seedPage(owner, bot, checklistInput(false));
  await database
    .update(openduetPages)
    .set({ content: sql`${openduetPages.content} - '_checklistRevision'` })
    .where(eq(openduetPages.id, saved.id));
  const legacy = await store.get(owner, saved.id);
  expect(legacy.checklistRevision).toHaveLength(64);
  expect((await store.get(owner, saved.id)).checklistRevision).toBe(
    legacy.checklistRevision,
  );
  const checked = await store.check(owner, saved.id, {
    block: 0,
    item: "coils",
    checked: true,
    expectedChecklistRevision: legacy.checklistRevision,
  });
  expect(checked.checklistRevision).toBe(legacy.checklistRevision);
  expect(checked.content).not.toHaveProperty("_checklistRevision");
  const read = readPageTool((id) => store.get(owner, id), { kind: "person" });
  expect(await read.execute({ id: saved.id })).not.toContain("_checklistRevision");
});
