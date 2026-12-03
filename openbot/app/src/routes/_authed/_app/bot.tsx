import { isTenantBot } from "@/lib/agents/primary-bot";
import { IconPlus } from "@tabler/icons-react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { createFileRoute, Navigate } from "@tanstack/react-router";
import { ChannelChat } from "@/components/channels/channel-chat";
import { ComputerChatControls } from "@/components/computer/computer-controls";
import { ComputerViewPanel } from "@/components/computer/computer-panel";
import { DetailPanel } from "@/components/layout/detail-panel";
import { SidebarToggleBar } from "@/components/layout/sidebar-toggle";
import { Button } from "@/components/ui/button";
import { defaultAgentId } from "@/lib/agents/default-agent";
import {
  type AgentProfile,
  agentKeys,
  agentListQueryOptions,
} from "@/lib/agents/queries";
import { channelListQueryOptions } from "@/lib/channels/queries";
import { tryClient } from "@/lib/client";
import { useActiveBot } from "@/lib/copilot/active-bot";
import { useBotThread } from "@/lib/copilot/bot-thread";
import { searchTextEntry } from "@/lib/search-text";

export const Route = createFileRoute("/_authed/_app/bot")({
  component: BotEntry,
  /*
   * `?agent=` is read as text whatever the router parsed it into (`searchText`), because search
   * values are JSON-parsed and a Bot id made of digits would otherwise arrive as a number and open
   * this deployment's default Bot rather than the named one. `?watch=` is a flag and is read as the
   * boolean it is parsed into: anything else is not the flag being set.
   */
  validateSearch: (
    search: Record<string, unknown>,
  ): { agent?: string; watch?: boolean } => ({
    ...searchTextEntry("agent", search.agent),
    ...(search.watch === true ? { watch: true } : {}),
  }),
});

/**
 * Which Bot this screen is for.
 *
 * WHATEVER THIS DEPLOYMENT ACTUALLY HAS. The default used to be a hardcoded `risk-analyst`, a name
 * from a tenant package this one is not: on a clone that ships anything else, opening this screen
 * without naming a Bot took the whole page down to an unstyled error boundary, because the chat
 * throws when asked for an agent the runtime never synced. OpenBot exists to be forked, so a Bot
 * name written into a route is a defect on every fork but the one it came from.
 *
 * A named Bot that this deployment does not have is answered in a sentence rather than thrown,
 * for the same reason: a mistyped link is not a crash.
 */
type BotDetailLookup =
  | { bot: AgentProfile; status: "found" }
  | { status: "missing" };

function isAgentEnvelope(body: unknown): body is { agent: AgentProfile } {
  if (body === null || typeof body !== "object") return false;
  const agent = (body as { agent?: unknown }).agent;
  return (
    agent !== null &&
    typeof agent === "object" &&
    typeof (agent as { id?: unknown }).id === "string" &&
    typeof (agent as { name?: unknown }).name === "string"
  );
}

async function loadExplicitBot(agentId: string): Promise<BotDetailLookup> {
  const response = await tryClient(
    `/api/agents/${encodeURIComponent(agentId)}`,
  );
  if (response.status === 404) return { status: "missing" };
  if (!response.ok) throw new Error("No se pudo cargar este asistente.");

  const body: unknown = await response.json().catch(() => null);
  if (!isAgentEnvelope(body))
    throw new Error("No se pudo cargar este asistente.");
  return { bot: body.agent, status: "found" };
}

function BotEntry() {
  const { agent, watch } = Route.useSearch();
  const { data: agents } = useQuery(agentListQueryOptions());
  if (!agent && !watch && agents?.some((profile) => isTenantBot(profile.id))) {
    return <Navigate to="/" replace />;
  }
  return <RouteComponent />;
}

function RouteComponent() {
  const search = Route.useSearch();
  const agent = search.agent === "" ? undefined : search.agent;
  const {
    data: agents,
    isError,
    isPending,
  } = useQuery(agentListQueryOptions());
  const agentId = agent ?? defaultAgentId(agents);
  const listedBot = agents?.find((candidate) => candidate.id === agentId);
  const detailAgentId = agent ?? "";
  const shouldLoadExplicitBot =
    Boolean(agent) && agents !== undefined && listedBot === undefined;
  const {
    data: detail,
    isError: isDetailError,
    isPending: isDetailPending,
  } = useQuery({
    enabled: shouldLoadExplicitBot,
    queryKey: agentKeys.botRouteDetail(detailAgentId),
    queryFn: () => loadExplicitBot(detailAgentId),
    retry: false,
  });
  const bot =
    listedBot ?? (detail?.status === "found" ? detail.bot : undefined);
  const known = bot !== undefined;

  if (isPending || (shouldLoadExplicitBot && isDetailPending)) return null;
  if (isError && agents === undefined) {
    return (
      <div className="flex h-screen items-center justify-center p-6">
        <p className="text-destructive text-sm" role="alert">
          No se pudieron cargar tus asistentes. Recarga la página.
        </p>
      </div>
    );
  }
  if (shouldLoadExplicitBot && isDetailError) {
    return (
      <div className="flex h-screen items-center justify-center p-6">
        <p className="text-destructive text-sm" role="alert">
          No se pudo cargar este asistente. Recarga la página.
        </p>
      </div>
    );
  }
  if (!agentId || !known) {
    return (
      <div className="flex h-screen items-center justify-center p-6">
        <p className="text-muted-foreground text-sm">
          {agent
            ? `No hay asistente llamado "${agent}".`
            : "Aún no hay asistentes."}
        </p>
      </div>
    );
  }

  /*
   * Keyed on the Bot, so the hooks below never see it change under them. They cannot be called
   * conditionally, and the guards above return before any of them run.
   */
  return <BotChat agentId={agentId} key={agentId} name={bot.name} />;
}

function BotChat({ agentId, name }: { agentId: string; name: string }) {
  // Tool calls here act on this Bot's own computer.
  useActiveBot(agentId);
  const { channel, pending, error, retry, startNew } = useBotThread(agentId);
  // ChannelChat follows server-authored turns through the roster's socket updates.
  // Keep that query active even when the conversation drawer has never been opened.
  useInfiniteQuery({
    ...channelListQueryOptions(),
    enabled: Boolean(channel),
    notifyOnChangeProps: [],
  });
  const { watch } = Route.useSearch();
  const navigate = Route.useNavigate();
  const showComputer = (open: boolean) =>
    navigate({
      search: (previous) => ({ ...previous, watch: open ? true : undefined }),
    });

  return (
    <DetailPanel
      title="Computadora"
      open={watch === true}
      onClose={() => showComputer(false)}
      detail={<ComputerViewPanel agentId={agentId} name={name} />}
    >
      <div className="flex h-full min-h-0 flex-col">
        <SidebarToggleBar />
        <header className="border-b px-6 py-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            {/*
             * The Bot this screen is actually showing. A name written into the markup is wrong on
             * every deployment whose package did not happen to use it, which is the same defect the
             * route default above was fixed for: this screen called whichever Bot you opened
             * "Browser Bot", including the one named something else two lines of state away.
             */}
            <h1 className="text-lg font-semibold">{name}</h1>
            {/*
             * Labelled rather than the bare icon button the sidebar uses for its own "start
             * something new" control: that one opens an empty screen, but this one throws away
             * whatever conversation is currently on screen, and a click with that consequence
             * deserves a word, not just a glyph.
             */}
            <div className="flex flex-wrap items-start gap-2">
              <ComputerChatControls
                computerId={agentId}
                open={watch === true}
                onOpenChange={showComputer}
              />
              <Button
                disabled={pending}
                onClick={startNew}
                size="sm"
                variant="ghost"
              >
                <IconPlus />
                Nueva charla
              </Button>
            </div>
          </div>
          <p className="text-sm text-muted-foreground">
            Pídele que abra una página y que la vea funcionar.
          </p>
        </header>
        {error ? (
          <div
            className="border-b bg-destructive/10 px-6 py-2 text-destructive text-sm"
            role="alert"
          >
            {error}
            <Button
              disabled={pending}
              onClick={retry}
              variant="ghost"
              size="sm"
            >
              Reintentar
            </Button>
          </div>
        ) : null}
        <div className="flex min-h-0 flex-1 flex-col">
          {channel ? (
            <ChannelChat
              channel={channel}
              runtimeAgentId={agentId}
              key={channel.id}
            />
          ) : pending ? (
            <p
              role="status"
              className="px-6 py-4 text-sm text-muted-foreground"
            >
              Abriendo conversación…
            </p>
          ) : null}
        </div>
      </div>
    </DetailPanel>
  );
}
