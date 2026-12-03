import type { Message } from "@ag-ui/core";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { ChannelChat } from "@/components/channels/channel-chat";
import { ConversationView } from "@/components/channels/conversation-view";
import {
  seedMessage,
  stashFirstMessage,
} from "@/components/channels/transcript-messages";
import { PersonalBoard } from "./personal-board";
import { ChatSuggestionProvider } from "@/components/shell/chat-suggestion";
import { useCheckInNotifications } from "@/components/shell/check-in-notifier";
import { primaryBot } from "@/lib/agents/primary-bot";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";
import { botAttentionQueryOptions } from "@/lib/bot-lifecycle/queries";
import { CheckInArrivalContext } from "@/lib/channels/check-in";
import { useMarkOpenChannelRead } from "@/lib/channels/mark-read";
import { localDateOf } from "@/lib/channels/morning-brief";
import { ONGOING_SEARCH_LIMIT, ongoingChannel } from "@/lib/channels/ongoing";
import {
  type AgentChannel,
  channelKeys,
  channelListQueryOptions,
} from "@/lib/channels/queries";
import { routeMessage } from "@/lib/channels/route";
import { startWithChosen } from "@/lib/channels/start";
import { client } from "@/lib/client";
import { newId } from "@/lib/new-id";

/**
 * The Chat tab: the person's one ongoing conversation with the product's own Bot.
 *
 * It is that Bot's most recent channel, drawn by the same chat every channel uses, so tool activity,
 * inline approvals, the password box and the Bot's computer all work here as they do anywhere. With
 * no channel yet, the first message makes one and the conversation carries on in place.
 */
export function ChatScreen() {
  const agents=useQuery(agentListQueryOptions());
  const bot=primaryBot(agents.data);
  const home=useQuery({queryKey:["personal-chat-home",bot?.id],enabled:!!bot,queryFn:()=>client<AgentChannel>("/api/openduet/chat-jobs/home?bot="+encodeURIComponent(bot!.id),"channel"),staleTime:Infinity});
  if(!bot||home.isError)return <LegacyChatScreen/>;
  if(!home.data)return null;
  return <PersonalBoard key={home.data.id} channelId={home.data.id} bot={bot.id}><OngoingChat bot={bot} channel={home.data} topic={null}/></PersonalBoard>;
}

function LegacyChatScreen() {
  const agents = useQuery(agentListQueryOptions());
  const bot = primaryBot(agents.data);
  const channels = useInfiniteQuery(channelListQueryOptions());
  const [started, setStarted] = useState<AgentChannel | null>(null);
  const channel =
    started ?? (bot ? ongoingChannel(channels.data, bot.id) : undefined);
  const searching =
    !channel &&
    channels.hasNextPage &&
    !channels.isFetchNextPageError &&
    (channels.data?.length ?? 0) < ONGOING_SEARCH_LIMIT;
  const { fetchNextPage, isFetching } = channels;

  // The roster is paged; a person with many other conversations may have this one further back.
  // A socket recovery can replace a page request with a refresh; resume once either finishes.
  useEffect(() => {
    if (bot && searching && !isFetching)
      void fetchNextPage({ cancelRefetch: false });
  }, [bot, searching, isFetching, fetchNextPage]);

  // Nothing while the first answers load: a placeholder inside a local round trip is a flicker.
  if (agents.isPending || channels.isPending) return null;
  if (!agents.data)
    return (
      <ScreenNotice alert>
        No se pudieron cargar tus asistentes. Recarga la página.
      </ScreenNotice>
    );
  if (!bot) return <ScreenNotice>Aún no hay asistentes.</ScreenNotice>;
  if (!channels.data)
    return (
      <ScreenNotice alert>
        No se pudo cargar tu conversación. Recarga la página.
      </ScreenNotice>
    );
  /*
   * A conversation that has never had a message is still the first day: one made only to hold the
   * Bot's background research, say. The greeting then goes into it rather than into a second
   * conversation.
   */
  if (channel && !started && channel.lastMessageAt === null)
    return <FirstMessage bot={bot} onStarted={setStarted} />;
  if (channel)
    return (
      <OngoingChat
        channel={channel}
        bot={bot}
        key={channel.id}
        topic={channels.data.find((row) => row.id === channel.id)?.summary}
      />
    );
  if (searching) return null;
  return <FirstMessage bot={bot} onStarted={setStarted} />;
}

function OngoingChat({
  channel,
  bot,
  topic,
}: {
  channel: AgentChannel;
  bot: AgentProfile;
  topic: string | null | undefined;
}) {
  // Open on screen is read, as it is on the conversation's own page.
  useMarkOpenChannelRead(channel.id);
  // A check-in that arrives while the person is elsewhere is worth a notification, unless muted.
  const attention = useQuery(botAttentionQueryOptions());
  const checkInArrived = useCheckInNotifications({
    name: bot.name,
    muted:
      attention.data?.find((row) => row.agentId === bot.id)?.notify === "none",
  });
  const chatBot = useMemo(
    () => ({ id: bot.id, name: bot.name }),
    [bot.id, bot.name],
  );

  return (
    <ChatSuggestionProvider bot={chatBot}>
      <CheckInArrivalContext.Provider value={checkInArrived}>
        <ChannelChat
          channel={channel}
          inShell
          runtimeAgentId={bot.id}
          topic={topic ?? null}
        />
      </CheckInArrivalContext.Provider>
    </ChatSuggestionProvider>
  );
}

/**
 * No conversation yet, or one that has never had a message: the first day. The first message creates
 * the channel, recorded as a choice of this Bot the way picking it anywhere else is, and the chat
 * takes over in place.
 *
 * Opening Chat never sends a greeting or reads connected apps. Only a person's submitted message
 * starts a turn; recurring work belongs to explicitly saved scheduled tasks.
 */
function FirstMessage({
  bot,
  onStarted,
}: {
  bot: AgentProfile;
  onStarted: (channel: AgentChannel) => void;
}) {
  const queryClient = useQueryClient();
  const createChannel = useMutation({
    mutationFn: (input: { agentId: string; date: string }) =>
      client<{ channel: AgentChannel; claimed: boolean }>(
        "/api/channels/first-day",
        "start",
        {
          method: "POST",
          body: input,
          fallback: "No se pudo iniciar la conversación. Inténtalo de nuevo.",
        },
      ),
  });
  const [sent, setSent] = useState<Message | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  /** Held before the first await, including until the handoff unmounts this composer. */
  const startingRef = useRef(false);
  /** Sends the person's first message. Throws so a failed send keeps the draft. */
  const start = async (text: string) => {
    if (startingRef.current)
      throw new Error(
        "La conversación se está iniciando. Inténtalo de nuevo en un momento.",
      );
    startingRef.current = true;
    setStarting(true);
    setError(null);
    setSent(seedMessage(text, newId()));
    try {
      await startWithChosen({
        agentId: bot.id,
        text,
        record: routeMessage,
        start: async (agentId, first) => {
          const result = await createChannel.mutateAsync({
            agentId,
            // Keep the existing channel claim without requesting a generated greeting.
            date: localDateOf(new Date()),
          });
          const channel = result.channel;
          queryClient.setQueryData(channelKeys.detail(channel.id), channel);
          stashFirstMessage(channel.id, first);
          onStarted(channel);
        },
      });
    } catch (caught) {
      startingRef.current = false;
      setStarting(false);
      setSent(null);
      setError(
        caught instanceof Error
          ? caught.message
          : "No se pudo iniciar la conversación. Inténtalo de nuevo.",
      );
      throw caught;
    }
  };

  return (
    <ConversationView
      inShell
      locationConsent={bot.id === "openduet"}
      messages={sent ? [sent] : []}
      notice={
        error ? (
          <p className="type-label pb-2 text-duet-red" role="alert">
            {error}
          </p>
        ) : null
      }
      // The composer keeps the draft for another try when this throws.
      onSubmit={(draft) => start(draft.text)}
      pending={starting}
    />
  );
}

/** A sentence in place of a screen that could not be drawn. */
export function ScreenNotice({
  children,
  alert = false,
}: {
  children: ReactNode;
  alert?: boolean;
}) {
  return (
    <div className="flex flex-1 items-center justify-center px-6 pt-[100px] text-center">
      <p
        className={
          alert ? "type-sub text-duet-red" : "type-sub text-duet-ink-2"
        }
        role={alert ? "alert" : undefined}
      >
        {children}
      </p>
    </div>
  );
}
