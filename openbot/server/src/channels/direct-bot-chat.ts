import { and, eq, isNull, sql } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import {
  AgentNotFoundError,
  type AgentProfileStore,
} from "../agents/profile-store";
import type { AgentActor } from "../agents/profile-types";
import type { AppVariables } from "../auth/guards";
import type { Database } from "../db/client";
import {
  channelAgents,
  channels,
  intelligenceChannelMappings,
} from "../db/schema";
import type { AgentChannel, ChannelStore } from "./routes";
import type { ThreadReader } from "./thread-routes";

export class DirectBotChatRefused extends Error {}

export type OpenDirectBotChat = (
  actor: AgentActor,
  agentId: string,
  threadId?: string,
) => Promise<AgentChannel>;

/** Give /bot the same durable ownership and approval continuation as a channel. */
export function createDirectBotChat(deps: {
  database: Database;
  profiles: AgentProfileStore;
  channels: ChannelStore;
  readThread: ThreadReader;
}): OpenDirectBotChat {
  return async (actor, agentId, threadId) => {
    if (!threadId) return deps.channels.create(actor, [agentId]);

    const id = await deps.database.transaction(async (transaction) => {
      // Two tabs adopting the same legacy thread must produce one mapping. All
      // ownership checks and the mapping change share this transaction.
      await transaction.execute(
        sql`select pg_advisory_xact_lock(hashtext(${`bot-chat:${threadId}`}))`,
      );
      if (!(await deps.profiles.getWithin(transaction, actor, agentId)))
        throw new AgentNotFoundError(agentId);

      const [mapped] = await transaction
        .select({
          channelId: intelligenceChannelMappings.channelId,
          userId: intelligenceChannelMappings.userId,
        })
        .from(intelligenceChannelMappings)
        .where(eq(intelligenceChannelMappings.threadId, threadId));
      if (mapped) {
        const roster = await transaction
          .select({ agentId: channelAgents.agentId })
          .from(channelAgents)
          .innerJoin(channels, eq(channels.id, channelAgents.channelId))
          .where(
            and(eq(channels.id, mapped.channelId), isNull(channels.deletedAt)),
          );
        if (
          mapped.userId !== actor.id ||
          roster.length !== 1 ||
          roster[0]?.agentId !== agentId
        )
          throw new DirectBotChatRefused(
            "Esta conversación no pertenece a este usuario y asistente.",
          );
        return mapped.channelId;
      }

      // A UUID or deployment namespace is not proof of ownership. Only the
      // authenticated person's upstream history may be adopted; outages fail
      // closed and leave the remembered history untouched.
      const known = await deps.readThread(threadId, actor.id);
      const channel = await deps.channels.create(actor, [agentId], transaction);
      if (known === "known") {
        await transaction
          .update(intelligenceChannelMappings)
          .set({ threadId })
          .where(
            and(
              eq(intelligenceChannelMappings.channelId, channel.id),
              eq(intelligenceChannelMappings.userId, actor.id),
            ),
          );
      }
      return channel.id;
    });
    const channel = await deps.channels.get(actor, id);
    if (!channel)
      throw new DirectBotChatRefused("La conversación ya no está disponible.");
    return channel;
  };
}

const inputSchema = z.strictObject({
  threadId: z
    .string()
    .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
    .optional(),
});

export function createDirectBotChatRoutes(
  open: OpenDirectBotChat,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.post("/:agentId", requireUser, async (context) => {
    const parsed = inputSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!parsed.success)
      return context.json(
        { error: "La conversación solicitada no es válida." },
        400,
      );
    try {
      const channel = await open(
        context.var.actor,
        context.req.param("agentId"),
        parsed.data.threadId,
      );
      return context.json({ channel });
    } catch (error) {
      if (
        error instanceof AgentNotFoundError ||
        error instanceof DirectBotChatRefused
      )
        return context.json(
          {
            error:
              "La conversación no está disponible para este usuario y asistente.",
          },
          403,
        );
      return context.json(
        {
          error:
            "No se pudo abrir la conversación. Inténtalo de nuevo; el historial sigue guardado.",
        },
        502,
      );
    }
  });
  return routes;
}
