import { OUTLOOK_ACCOUNT_KEYS } from "@openbot/shared/outlook-table";
import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import type { AppVariables } from "../auth/guards";
import { PluginRefusedError } from "../plugins/store";
import type { MemoryIngestion } from "./ingestion";
import type { MemoryStore } from "./store";
import {
  MAX_CONNECTOR_RESPONSE_BYTES,
  MemoryNotFoundError,
  MemoryRefusedError,
  MemoryUnavailableError,
} from "./types";

const outlookFilters = z.strictObject({
  account: z.enum(OUTLOOK_ACCOUNT_KEYS).optional(),
  from: z.iso
    .datetime()
    .optional()
    .transform((value) => (value ? new Date(value) : undefined)),
  before: z.iso
    .datetime()
    .optional()
    .transform((value) => (value ? new Date(value) : undefined)),
  page: z
    .string()
    .regex(/^\d+$/)
    .default("1")
    .transform(Number)
    .pipe(z.number().int().min(1)),
});
const outlookMessageIds = z.strictObject({
  memoryId: z.string().min(1).max(160),
  messageId: z
    .string()
    .min(1)
    .max(512)
    .regex(/^[\w+/=-]+$/),
});

export function createMemoryRoutes(
  store: MemoryStore,
  ingestion: MemoryIngestion,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
) {
  const routes = new Hono<{ Variables: AppVariables }>();
  const smallBody = bodyLimit({ maxSize: 16_384 });
  // An Outlook import can be edited at its original size. A JSON string may escape each byte
  // into six characters; the store still checks the unescaped content against its source limit.
  const editBody = bodyLimit({
    maxSize: 6 * MAX_CONNECTOR_RESPONSE_BYTES + 1024,
  });
  routes.use("*", requireUser);
  routes.onError((error, context) => {
    if (error instanceof MemoryNotFoundError)
      return context.json({ error: error.message }, 404);
    // A connector's policy refusing the read is an answer to give the person, as it is on the
    // plugin routes, and the same sentence `sync` saves on the source.
    if (
      error instanceof MemoryRefusedError ||
      error instanceof PluginRefusedError
    )
      return context.json({ error: error.message }, 400);
    if (error instanceof MemoryUnavailableError)
      return context.json({ error: error.message }, 503);
    console.error(
      JSON.stringify({
        type: "memory-route-error",
        error: error.name,
        context: { route: context.req.path },
        timestamp: new Date().toISOString(),
      }),
    );
    return context.json({ error: "Memory is unavailable. Try again." }, 503);
  });
  routes.get("/", async (context) =>
    context.json({ memories: await store.list(context.var.actor.id) }),
  );
  routes.get("/outlook-archives", async (context) =>
    context.json({
      archives: await store.outlookArchive.list(context.var.actor.id),
    }),
  );
  routes.get("/outlook-table", async (context) => {
    const parsed = outlookFilters.safeParse(context.req.query());
    if (!parsed.success)
      throw new MemoryRefusedError("Los filtros de Outlook no son válidos.");
    const { from, before } = parsed.data;
    if (from && before && from >= before)
      throw new MemoryRefusedError("El rango de fechas no es válido.");
    const outlook = await store.outlookArchive.table(
      context.var.actor.id,
      parsed.data,
    );
    context.header("Cache-Control", "private, no-store");
    return context.json({ outlook });
  });
  routes.get("/outlook-message", async (context) => {
    const parsed = outlookMessageIds.safeParse(context.req.query());
    if (!parsed.success)
      throw new MemoryRefusedError("El identificador del correo no es válido.");
    const { memoryId, messageId } = parsed.data;
    const outlook = await ingestion.readOutlookMessage(
      context.var.actor.id,
      memoryId,
      messageId,
    );
    context.header("Cache-Control", "private, no-store");
    return context.json({ outlook });
  });
  routes.get("/:id/outlook", async (context) => {
    const requested = context.req.query("page") ?? "1";
    const page = Number(requested);
    if (!/^\d+$/.test(requested) || !Number.isSafeInteger(page) || page < 1)
      throw new MemoryRefusedError("El número de página no es válido.");
    return context.json({
      outlook: await store.outlookArchive.page(
        context.var.actor.id,
        context.req.param("id"),
        page,
      ),
    });
  });
  routes.post("/:id/outlook", smallBody, async (context) => {
    await ingestion.startOutlookArchive(
      context.var.actor.id,
      context.req.param("id"),
    );
    return context.json({ queued: true }, 202);
  });
  routes.post("/", smallBody, async (context) =>
    context.json(
      {
        memory: await store.create(
          context.var.actor.id,
          await body(context.req.raw),
        ),
      },
      201,
    ),
  );
  routes.get("/sources", async (context) =>
    context.json({ sources: await store.sources(context.var.actor.id) }),
  );
  routes.get("/sources/available/:botId", async (context) =>
    context.json({
      tools: await ingestion.availableSources(
        context.var.actor.id,
        context.req.param("botId"),
      ),
    }),
  );
  routes.post("/sources", smallBody, async (context) =>
    context.json(
      await ingestion.createSource(
        context.var.actor.id,
        await body(context.req.raw),
      ),
      201,
    ),
  );
  routes.patch("/sources/:id", smallBody, async (context) => {
    const input = await body(context.req.raw);
    if (
      !input ||
      typeof input !== "object" ||
      !("enabled" in input) ||
      typeof input.enabled !== "boolean"
    )
      throw new MemoryRefusedError("Choose whether this source is enabled.");
    return context.json({
      source: await store.setSourceEnabled(
        context.var.actor.id,
        context.req.param("id"),
        input.enabled,
      ),
    });
  });
  routes.post("/sources/:id/sync", smallBody, async (context) =>
    context.json(
      await ingestion.sync(context.var.actor.id, context.req.param("id")),
    ),
  );
  routes.delete("/sources/:id", async (context) => {
    await store.removeSource(context.var.actor.id, context.req.param("id"));
    return context.body(null, 204);
  });
  routes.patch("/:id", editBody, async (context) =>
    context.json({
      memory: await store.update(
        context.var.actor.id,
        context.req.param("id"),
        await body(context.req.raw),
      ),
    }),
  );
  routes.delete("/:id", async (context) => {
    await store.remove(context.var.actor.id, context.req.param("id"));
    return context.body(null, 204);
  });
  return routes;
}
async function body(request: Request): Promise<unknown> {
  if (!request.headers.get("content-type")?.includes("application/json"))
    throw new MemoryRefusedError("Supply JSON memory settings.");
  try {
    return await request.json();
  } catch {
    throw new MemoryRefusedError("The memory settings could not be read.");
  }
}
