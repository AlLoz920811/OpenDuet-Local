import { createAmazonBedrock } from "@ai-sdk/amazon-bedrock";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import { defaultProvider } from "@aws-sdk/credential-provider-node";
import { deploymentBudget } from "@openbot/shared/model-budget";
import { budgetedModelFetch } from "@openbot/shared/model-fetch";
import { Hash } from "@smithy/hash-node";
import { SignatureV4 } from "@smithy/signature-v4";
import { configuredModelAllowed } from "../admin/controls";
import type { ChatContext } from "../agents/chat-context";
import { efficientModel } from "../agents/efficient-model";
import type { PlanLanguageModel } from "../agents/plan-model";
import {
  createVertexChatModel,
  type VertexChat,
} from "../agents/vertex-chat-model";
import {
  BackupUnavailable,
  agentFailoverModel,
} from "./orchestration-failover";
import { agentModelRef, gemini4AgentModels } from "./multiagent/contracts";
import type { MotionRole } from "./multiagent/motion";

export type OrchestrationRole = keyof typeof gemini4AgentModels | "direct";
type BedrockModelFactory = (
  model: string,
  effort: string,
  tools?: readonly string[],
  archive?: ChatContext,
) => PlanLanguageModel;

const orchestratorRuntimeProfiles = new Set(["us.xai.grok-4.7", "us.amazon.ergo-1.0"]);
const novaGeospatialProfile = "us.amazon.nova-2-lite-v1:0";
const ergoProfile = "us.amazon.ergo-1.0";

export type OrchestrationBackups = {
  foundryKey?: string;
  bedrockRegionalModel?: string;
  bedrock?: BedrockModelFactory;
  orchestratorBedrock?: { model: string; create: BedrockModelFactory };
  geospatialBedrock?: NonNullable<OrchestrationBackups["bedrock"]>;
  geospatialBedrockModels?: Partial<Record<"geospatial" | "evaluator", string>>;
  motionBedrock?: NonNullable<OrchestrationBackups["bedrock"]>;
  bedrockSearch?: (
    body: Record<string, unknown>,
    signal: AbortSignal,
  ) => Promise<Response>;
};

export function backupModels(
  role: OrchestrationRole,
  effort: string,
  bedrockRegionalModel?: string,
) {
  const opus = [
    "architect",
    "developer",
    "azure",
    "auditor",
    "programador",
    "modelador",
  ];
  const useHaiku = ["direct", "memory", "geospatial", "auxiliar"].includes(
    role,
  );
  return {
    foundry: {
      model: ["architect", "auditor"].includes(role)
        ? "gpt-6.2-astra"
        : "gpt-6.2-sol",
      effort: role === "evaluator" ? "high" : effort,
    },
    bedrock: {
      model:
        bedrockRegionalModel ??
        `anthropic.claude-${useHaiku ? "haiku" : opus.includes(role) ? "opus" : "sonnet"}-5-5`,
      effort,
    },
  };
}

export function motionBackupModels(role: MotionRole | "evaluator", effort: string) {
  const review = role === "director" || role === "auditor" || role === "evaluator";
  const light = role === "tecnico_render" || role === "publicador" || role === "auxiliar";
  return {
    foundry: { model: review ? "gpt-6.2-astra" : "gpt-6.2-sol", effort },
    bedrock: { model: `anthropic.claude-${review ? "opus" : light ? "haiku" : "sonnet"}-5-5`, effort },
  };
}

export function bedrockBackupForRole(
  backups: OrchestrationBackups,
  role: OrchestrationRole,
  effort: string,
) {
  const override = role === "orchestrator" || role === "direct" ? backups.orchestratorBedrock : undefined;
  const model = override?.model ?? backupModels(role, effort, backups.bedrockRegionalModel).bedrock.model;
  const create = override?.create ?? backups.bedrock;
  if (!create || !configuredModelAllowed("bedrock/" + model)) return;
  return {
    model,
    create: (tools?: readonly string[], archive?: ChatContext) => create(model, effort, tools, archive),
  };
}

export function bedrockConnection(
  environment: NodeJS.ProcessEnv,
  dependencies: {
    request?: typeof fetch;
    credentials?: ReturnType<typeof defaultProvider>;
    invocation?: "geo-us";
  } = {},
): Omit<OrchestrationBackups, "foundryKey"> {
  const region = environment.OPENDUET_BEDROCK_REGION?.trim();
  if (!region) return {};
  if (!/^[a-z]{2}(?:-[a-z0-9]+)+-\d+$/.test(region))
    throw new Error("Invalid OPENDUET_BEDROCK_REGION.");
  const bedrockRegionalModel =
    environment.OPENDUET_BEDROCK_REGIONAL_MODEL?.trim() || undefined;
  if (
    bedrockRegionalModel &&
    !/^anthropic\.claude-[a-z0-9-]+$/.test(bedrockRegionalModel)
  )
    throw new Error("Invalid OPENDUET_BEDROCK_REGIONAL_MODEL.");
  const profile = environment.OPENDUET_BEDROCK_PROFILE?.trim() || undefined;
  const useGeoProfile = dependencies.invocation === "geo-us";
  if (useGeoProfile && !/^us-(?:east|west)-\d$/.test(region)) return {};
  const orchestratorModel = useGeoProfile ? undefined : environment.OPENDUET_BEDROCK_ORCHESTRATOR_MODEL?.trim();
  if (orchestratorModel && (!orchestratorRuntimeProfiles.has(orchestratorModel) || !/^us-(?:east|west)-\d$/.test(region)))
    throw new Error("OPENDUET_BEDROCK_ORCHESTRATOR_MODEL requires a supported US Bedrock Runtime profile in a US region.");
  const geospatialBedrockModels = useGeoProfile ? {
    geospatial: environment.OPENDUET_BEDROCK_GEOSPATIAL_MODEL?.trim() || undefined,
    evaluator: environment.OPENDUET_BEDROCK_GEOSPATIAL_EVALUATOR_MODEL?.trim() || undefined,
  } : undefined;
  const geospatialProfiles = Object.values(geospatialBedrockModels ?? {});
  const hasNova = geospatialProfiles.includes(novaGeospatialProfile);
  if (geospatialProfiles.some(model => model && model !== novaGeospatialProfile && model !== ergoProfile))
    throw new Error("Unsupported Bedrock US profile for a geospatial role.");
  const responsesProfiles = new Set([
    ...(orchestratorModel ? [orchestratorModel] : []),
    ...geospatialProfiles.filter(model => model === ergoProfile),
  ]);
  const endpoint = useGeoProfile
    ? `https://bedrock-runtime.${region}.amazonaws.com`
    : `https://bedrock-mantle.${region}.api.aws`;
  const runtimeBase = "https://bedrock-runtime." + region + ".amazonaws.com/openai/v1";
  const credentials = dependencies.credentials ?? defaultProvider({ profile });
  const createSigner = (service: string) => new SignatureV4({
    region,
    service,
    credentials,
    sha256: Hash.bind(null, "sha256"),
  });
  const signer = createSigner(useGeoProfile ? "bedrock" : "bedrock-mantle");
  const runtimeSigner = responsesProfiles.size ? createSigner("bedrock") : undefined;
  const signedFetch = (async (input, init) => {
    let url = new URL(String(input));
    const responsesSigner = url.href === runtimeBase + "/responses" ? runtimeSigner : undefined;
    const novaRequest = hasNova && url.origin === endpoint &&
      decodeURIComponent(url.pathname) === `/model/${novaGeospatialProfile}/converse`;
    if (
      (!responsesSigner && !novaRequest && ![
        `${endpoint}/anthropic/v1/messages`,
        `${endpoint}/openai/v1/responses`,
      ].includes(url.href)) ||
      init?.method !== "POST" ||
      typeof init.body !== "string"
    )
      throw new Error("Unexpected Bedrock request.");
    init.signal?.throwIfAborted();
    let body = init.body;
    if (responsesSigner && !responsesProfiles.has(JSON.parse(body).model))
      throw new Error("Unexpected model for the OpenDuet Bedrock Runtime backup.");
    if (novaRequest) {
      const request = JSON.parse(body) as { toolConfig?: { tools?: { toolSpec?: { strict?: boolean } }[] } };
      // Nova accepts tool schemas but rejects the Converse strict flag. The gateway still validates arguments.
      for (const tool of request.toolConfig?.tools ?? []) {
        if (tool.toolSpec) delete tool.toolSpec.strict;
      }
      body = JSON.stringify(request);
    } else if (useGeoProfile && !responsesSigner) {
      if (url.pathname !== "/anthropic/v1/messages")
        throw new Error("Unexpected Bedrock US profile request.");
      const { model, stream, ...message } = JSON.parse(body);
      if (stream || !/^anthropic\.claude-(?:haiku|sonnet|opus)-5-5$/.test(model))
        throw new Error("Unsupported Bedrock US profile model or request.");
      url = new URL(`/model/us.${model}/invoke`, endpoint);
      body = JSON.stringify({ ...message, anthropic_version: "bedrock-2023-05-31" });
    }
    const headers = new Headers(init.headers);
    headers.delete("x-api-key");
    headers.delete("authorization");
    headers.set("host", url.host);
    let signedHeaders: Record<string, string>;
    try {
      const signed = await (responsesSigner ?? signer).sign({
        method: "POST",
        protocol: url.protocol,
        hostname: url.hostname,
        path: url.pathname,
        headers: Object.fromEntries(headers),
        body,
      });
      signedHeaders = signed.headers;
    } catch (error) {
      init.signal?.throwIfAborted();
      if (
        error instanceof Error &&
        [
          "CredentialsProviderError",
          "TokenProviderError",
          "SSOProviderInvalidToken",
        ].includes(error.name)
      )
        throw new BackupUnavailable("Bedrock credentials are unavailable.");
      throw error;
    }
    init.signal?.throwIfAborted();
    return (dependencies.request ?? fetch)(url, {
      ...init,
      body,
      headers: signedHeaders,
      redirect: "error",
    });
  }) as typeof fetch;
  const provider = createAnthropic({
    baseURL: `${endpoint}/anthropic/v1`,
    apiKey: "bedrock-sigv4",
    fetch: signedFetch,
  });
  const nova = hasNova ? createAmazonBedrock({
    region,
    baseURL: endpoint,
    apiKey: "bedrock-sigv4",
    fetch: signedFetch,
  }) : undefined;
  const bedrock: NonNullable<OrchestrationBackups["bedrock"]> = (
    model,
    effort,
    tools,
    archive,
  ) => {
    if (nova && model === novaGeospatialProfile) {
      return efficientModel(
        nova(model), "bedrock", model, undefined,
        deploymentBudget("bedrock", model, endpoint, environment), tools, archive, true,
      );
    }
    if (useGeoProfile && createResponsesModel && responsesProfiles.has(model))
      return createResponsesModel(model, effort, tools, archive);

    const inner = provider(model);
    const transport = efficientModel(
      inner,
      "bedrock",
      model,
      undefined,
      deploymentBudget("bedrock", model, endpoint),
      tools,
      archive,
      true,
    );
    type Options = Parameters<PlanLanguageModel["doGenerate"]>[0];
    const prepare = (options: Options): Options => ({
      ...options,
      // Bedrock uses Claude's native Messages options with credentials signed by AWS.
      providerOptions: {
        anthropic: {
          ...(model.endsWith("-5-5")
            ? { effort: effort === "xhigh" ? "high" : effort }
            : {}),
          structuredOutputMode: "outputFormat",
          disableParallelToolUse: true,
        },
      },
    });
    return {
      ...transport,
      doGenerate: (options) => transport.doGenerate(prepare(options)),
      doStream: (options) => transport.doStream(prepare(options)),
    };
  };
  const searchModel = "openai.gpt-5.6-terra";
  const responsesProvider = responsesProfiles.size ? createOpenAI({
    baseURL: runtimeBase,
    apiKey: "bedrock-sigv4",
    fetch: signedFetch,
  }) : undefined;
  const createResponsesModel: BedrockModelFactory | undefined = responsesProvider && ((model, effort, tools, archive) => {
    const budget = deploymentBudget("bedrock", model, runtimeBase, environment);
    const transport = efficientModel(
      responsesProvider.responses(model),
      "bedrock",
      model,
      undefined,
      budget,
      tools,
      archive,
      true,
    );
    const reasoningEffort = effort === "medium" || effort === "high" || effort === "xhigh" ? effort : "low";
    const prepare = (options: Parameters<PlanLanguageModel["doGenerate"]>[0]) => {
      const outputLimit = Math.min(options.maxOutputTokens ?? budget.policy.outputTokens, budget.policy.outputTokens);
      // Short chat turns need room for the actual delegation call within Ergo's output allowance.
      const effortForRequest = model === ergoProfile && outputLimit <= 1536 ? "low" : reasoningEffort;
      return {
        ...options,
        providerOptions: {
          openai: { reasoningEffort: effortForRequest, forceReasoning: true, store: false, parallelToolCalls: false },
        },
      };
    };
    return {
      ...transport,
      doGenerate: options => transport.doGenerate(prepare(options)),
      doStream: options => transport.doStream(prepare(options)),
    };
  });
  if (bedrockRegionalModel && !useGeoProfile)
    deploymentBudget("bedrock", bedrockRegionalModel, endpoint);
  return {
    bedrock,
    bedrockRegionalModel,
    geospatialBedrockModels,
    ...(orchestratorModel && createResponsesModel
      ? { orchestratorBedrock: { model: orchestratorModel, create: createResponsesModel } }
      : {}),
    bedrockSearch: (body, signal) => {
      if (!configuredModelAllowed(`bedrock/${searchModel}`))
        throw new BackupUnavailable(
          "Bedrock web search is unavailable for this deployment.",
        );
      return budgetedModelFetch(
        "bedrock",
        searchModel,
        endpoint,
        signedFetch,
        environment,
        undefined,
        true,
      )(`${endpoint}/openai/v1/responses`, {
        method: "POST",
        signal,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...body,
          model: searchModel,
          max_output_tokens: 2048,
          store: false,
          tools: [
            {
              type: "web_search",
              search_context_size: "low",
              external_web_access: false,
            },
          ],
        }),
      });
    },
  };
}

export function geospatialBedrockConnection(environment: NodeJS.ProcessEnv) {
  return bedrockConnection(environment, { invocation: "geo-us" });
}

export function createOrchestrationChatModel(
  config: VertexChat,
  backups: OrchestrationBackups | undefined,
  role: "direct" | "orchestrator",
  initialTools: readonly string[] = [],
  archive?: ChatContext,
): PlanLanguageModel {
  const vertex = createVertexChatModel(config, initialTools, archive);
  if (!backups) return vertex;
  const { foundry } = backupModels(
    role,
    config.effort,
    backups.bedrockRegionalModel,
  );
  const foundryTransport =
    backups.foundryKey && configuredModelAllowed(agentModelRef(foundry.model))
      ? efficientModel(
          `openai/${foundry.model}`,
          "openai",
          foundry.model,
          backups.foundryKey,
          undefined,
          initialTools,
          archive,
          true,
        )
      : undefined;
  const foundryModel: PlanLanguageModel | undefined = foundryTransport && {
    ...foundryTransport,
    doGenerate: (options) =>
      foundryTransport.doGenerate({
        ...options,
        providerOptions: {
          openai: { reasoningEffort: foundry.effort, store: false },
        },
      }),
    doStream: (options) =>
      foundryTransport.doStream({
        ...options,
        providerOptions: {
          openai: { reasoningEffort: foundry.effort, store: false },
        },
      }),
  };
  const bedrockModel = bedrockBackupForRole(backups, role, config.effort)?.create(initialTools, archive);
  return agentFailoverModel(vertex, foundryModel, bedrockModel);
}

export function withFoundryAgentBackup(
  primary: PlanLanguageModel,
  backups: OrchestrationBackups | undefined,
  effort: string,
  initialTools: readonly string[],
  archive?: ChatContext,
) {
  if (!backups?.bedrock) return primary;
  const { bedrock } = backupModels("orchestrator", effort, backups.bedrockRegionalModel);
  return agentFailoverModel(
    primary,
    configuredModelAllowed(`bedrock/${bedrock.model}`)
      ? backups.bedrock(bedrock.model, bedrock.effort, initialTools, archive)
      : undefined,
  );
}
