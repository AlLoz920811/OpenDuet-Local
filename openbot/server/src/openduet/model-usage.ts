import { modelUsageSnapshots } from "@openbot/shared/model-budget";
import type {
  ModelUsage,
  ModelUsageReport,
  UsageModelDefinition,
  UsageSource,
} from "@openbot/shared/model-usage";
import { buildUsageCatalog } from "@openbot/shared/model-usage-catalog";
import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import type { AppVariables } from "../auth/guards";
import { requireAdmin } from "../auth/guards";
import type { ManagedAgentConfig } from "../config";
import { usageModelCatalog } from "./model-catalog";

const count = z.number().int().nonnegative();
const tokens = z.object({ input: count, output: count, total: count });
const snapshot = z.object({
  id: z.string().max(100),
  model: z.string().max(200),
  provider: z.string().max(80),
  since: count,
  sampledAt: count,
  readyAt: count,
  cooldownUntil: count,
  tokensPerMinute: count.positive(),
  requestsPerMinute: count.positive(),
  reservedTokens: count,
  requestsInMinute: count,
  requests: count,
  queued: count,
  reportedResponses: count,
  unreportedResponses: count,
  actual: tokens,
  actualInMinute: tokens,
  requestBreakdown: z
    .object({
      instructions: count,
      currentTurn: count,
      history: count,
      toolResults: count,
      toolSchemas: count,
      other: count,
      outputReserve: count,
      inputLimit: count,
      contextTokensSaved: count.optional(),
      sampledAt: count,
    })
    .optional(),
});

/** Only the installed harness receives our token; redirects cannot forward it to a third party. */
export function createUsageReader(
  managed: ManagedAgentConfig | undefined,
  request: typeof fetch = fetch,
  local = modelUsageSnapshots,
  catalog: () => UsageModelDefinition[] = usageModelCatalog,
) {
  let cached: { until: number; value: ModelUsageReport } | undefined;
  let pending: Promise<ModelUsageReport> | undefined;
  const lastModels = new Map<string, ModelUsage[]>();
  const collect = async (): Promise<ModelUsageReport> => {
    const sources: UsageSource[] = [
      { id: "server", label: "Servidor", available: true, models: local() },
    ];
    if (managed) {
      const endpoints = [
        ...new Set(
          [managed.endpoint?.href, managed.alsoRun?.href].filter(
            (url): url is string => Boolean(url),
          ),
        ),
      ];
      sources.push(
        ...(await Promise.all(
          endpoints.map(async (endpoint, index) => {
            const source: UsageSource = {
              id: `harness-${index}`,
              label: endpoints.length === 1 ? "Agente" : `Agente ${index + 1}`,
              available: false,
              models: [],
            };
            try {
              const response = await request(new URL("./usage", endpoint), {
                headers: { "x-openbot-agent-token": managed.token },
                signal: AbortSignal.timeout(2_000),
                redirect: "error",
              });
              if (!response.ok) throw new Error("Unavailable");
              const body = z
                .object({ models: z.array(snapshot).max(100) })
                .parse(await response.json());
              // Rebase remote timestamps to this server's clock, retaining process uptime.
              const receivedAt = Date.now();
              source.models = body.models.map((model) => {
                const offset = receivedAt - model.sampledAt;
                return {
                  ...model,
                  sampledAt: receivedAt,
                  since: model.since + offset,
                  readyAt: model.readyAt + offset,
                  cooldownUntil: model.cooldownUntil + offset,
                  ...(model.requestBreakdown
                    ? {
                        requestBreakdown: {
                          ...model.requestBreakdown,
                          sampledAt: model.requestBreakdown.sampledAt + offset,
                        },
                      }
                    : {}),
                };
              });
              source.available = true;
              lastModels.set(endpoint, source.models);
            } catch {
              // Keep identities through a disconnect; the catalogue masks all unavailable counts.
              source.models = lastModels.get(endpoint) ?? [];
            }
            return source;
          }),
        )),
      );
    }
    return {
      sampledAt: Date.now(),
      sources,
      catalog: buildUsageCatalog(sources, catalog()),
    };
  };
  return async () => {
    if (cached && cached.until > Date.now()) return cached.value;
    pending ??= collect()
      .then((value) => {
        cached = { until: Date.now() + 1_000, value };
        return value;
      })
      .finally(() => {
        pending = undefined;
      });
    return pending;
  };
}

export function createModelUsageRoutes(
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
  read: () => Promise<ModelUsageReport>,
) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.get("/", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;
    context.header("cache-control", "no-store");
    return context.json({ usage: await read() });
  });
  return routes;
}
