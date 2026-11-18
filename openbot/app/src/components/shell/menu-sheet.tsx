import {
  IconArchive,
  IconChevronRight,
  IconSearch,
  IconStack2,
  IconX,
} from "@tabler/icons-react";
import { useMutation, useQueries, useQuery } from "@tanstack/react-query";
import { Link, type LinkOptions, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useId, useMemo, useRef, useState } from "react";
import { BotsNavBadge } from "@/components/bot-profile/attention";
import { ChannelGlyph } from "@/components/duet/channel-look";
import { DuetIcon, type DuetIconName } from "@/components/duet/icons";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { useOnScreen } from "@/hooks/use-on-screen";
import { signOutMutationOptions } from "@/lib/auth/mutations";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import {
  conversationTitle,
  firstMessageQueryOptions,
} from "@/lib/channels/conversation-title";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { archiveDuetChannelMutationOptions } from "@/lib/duet-channels/mutations";
import type { DuetChannel } from "@/lib/duet-channels/queries";
import { useDuetChannels } from "@/lib/duet-channels/use-channel";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

type Page = {
  label: string;
  to: LinkOptions["to"];
  icon: DuetIconName;
  badge?: ReactNode;
};

/**
 * The pages OpenBot's sidebar used to list, other than Settings. A person sets their Bots up here
 * and comes back rarely, so these wait under Manage, closed until somebody opens it.
 */
const MANAGE_PAGES: Page[] = [
  { label: "Asistentes", to: "/bots", icon: "bolt", badge: <BotsNavBadge /> },
  { label: "Conexiones", to: "/connections", icon: "plug" },
  { label: "Habilidades", to: "/capabilities/skills", icon: "box" },
  { label: "Memoria", to: "/capabilities/memory", icon: "bulb" },
  { label: "Tareas programadas", to: "/tasks", icon: "repeat" },
  { label: "Crear", to: "/make", icon: "sparkle" },
  { label: "Agentes", to: "/agents", icon: "agents" },
  { label: "Consumo", to: "/usage", icon: "activity" },
  {
    label: "Reglas de aprobación",
    to: "/settings/approvals",
    icon: "shieldCheck",
  },
];

/** Whether Manage was left open, kept in this browser between visits. */
export const MANAGE_STORAGE_KEY = "openbot.menu-manage";
/** Whether Archived was left open, kept the same way. */
export const ARCHIVED_STORAGE_KEY = "openduet.menu-archived";

/** Everything's line under its name. */
export const EVERYTHING_LINE =
  "Contexto de las conversaciones de todos los canales";

function searchText(text: string) {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("es");
}

/**
 * Only the exact stored `open` starts a group open. A key never written, or storage this browser will
 * not give us, leaves it closed, which is where it starts for everybody.
 */
function rememberedOpen(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === "open";
  } catch {
    return false;
  }
}

function rememberOpen(key: string, open: boolean): void {
  try {
    window.localStorage.setItem(key, open ? "open" : "closed");
  } catch {
    // Storage can be unavailable or full. The group still opens; it just starts closed next time.
  }
}

/** A group in the menu that opens and closes, and remembers which it was in this browser. */
function useRememberedGroup(key: string) {
  const [open, setOpen] = useState(() => rememberedOpen(key));
  const id = useId();
  return {
    open,
    id,
    toggle: () => {
      rememberOpen(key, !open);
      setOpen(!open);
    },
  };
}

/**
 * A row in the menu: a line glyph and the place's name at the drawer's size (parity-spec 1.1, 2.3),
 * at least 48px tall, on the filled capsule when it is where you are.
 */
const ROW =
  "type-nav flex min-h-12 w-full items-center gap-3 rounded-[22px] px-3 font-medium text-duet-ink transition-colors duration-[var(--duet-dur-tap)] hover:bg-duet-tile active:bg-duet-tile focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-duet-accent/40 [&_svg]:shrink-0 [&_svg]:text-duet-ink-2";

/** The glyph at the head of a menu row. */
function RowIcon({ name }: { name: DuetIconName }) {
  return <DuetIcon name={name} size={22} />;
}

/** A row with a disc, a name and a line under it: Everything and each channel. */
const TALL_ROW =
  "flex min-h-[50px] w-full items-center gap-3 rounded-[24px] px-2.5 py-1.5 text-left transition-colors hover:bg-duet-tile focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-duet-violet/40";

/** Search and creation stay in reach; history and settings share one scroll region. */
export function MenuSheet({
  open,
  onOpenChange,
  onNewChannel,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** New channel was pressed: close the drawer and open the sheet. Absent, the row is not drawn. */
  onNewChannel?: () => void;
}) {
  const navigate = useNavigate();
  const { data: user } = useQuery(currentUserQueryOptions());
  const { data: capabilities } = useQuery(deploymentCapabilitiesQueryOptions());
  const signOut = useMutation(signOutMutationOptions(queryClient));
  const manage = useRememberedGroup(MANAGE_STORAGE_KEY);
  const archived = useRememberedGroup(ARCHIVED_STORAGE_KEY);
  const { bot, agents, list } = useDuetChannels();
  const [search, setSearch] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  const unarchive = useMutation(archiveDuetChannelMutationOptions(queryClient));
  const close = () => onOpenChange(false);
  const channels = useMemo(
    () =>
      [...(list.data?.channels ?? [])].sort((a, b) =>
        a.createdAt.localeCompare(b.createdAt),
      ),
    [list.data?.channels],
  );
  // Subscribe to already resolved titles, without fetching every conversation to search it.
  // EarlierLink still reads first messages only while its row is on screen.
  const legacy = channels.filter((channel) => !channel.dressed);
  const readable = legacy.filter(
    (channel) => channel.threadId && channel.agentIds.length === 1,
  );
  const firstMessages = useQueries({
    queries: readable.map((channel) => ({
      ...firstMessageQueryOptions(
        channel.threadId ?? "",
        channel.agentIds[0] ?? "",
        channel.lastMessageAt !== null,
      ),
      enabled: false,
      refetchInterval: false as const,
    })),
  });
  const firstById = new Map(
    readable.map((channel, index) => [channel.id, firstMessages[index]?.data]),
  );
  const titles = new Map(
    legacy.map((channel) => [
      channel.id,
      conversationTitle({
        ...channel,
        firstMessage: firstById.get(channel.id),
      }),
    ]),
  );
  const needle = searchText(search.trim());
  const matches = (channel: DuetChannel) =>
    !needle ||
    searchText(
      channel.dressed
        ? `${channel.name} ${channel.purpose ?? ""}`
        : (titles.get(channel.id) ?? ""),
    ).includes(needle);
  const current = channels.filter(
    (channel) =>
      channel.dressed && channel.archivedAt === null && matches(channel),
  );
  // Newest put away first.
  const away = channels
    .filter((channel) => channel.archivedAt !== null && matches(channel))
    .sort((a, b) => (b.archivedAt ?? "").localeCompare(a.archivedAt ?? ""));
  // Most recently used first. One where nothing was ever said has nothing to go back to.
  const earlier = channels
    .filter(
      (channel) =>
        !channel.dressed &&
        channel.archivedAt === null &&
        channel.lastMessageAt !== null &&
        matches(channel),
    )
    .sort((a, b) =>
      (b.lastMessageAt ?? b.createdAt).localeCompare(
        a.lastMessageAt ?? a.createdAt,
      ),
    );
  const loading = agents.isPending || (Boolean(bot) && list.isPending);
  const failed = agents.isError || (Boolean(bot) && list.isError);
  const resultCount = current.length + earlier.length + away.length;
  const showArchived = archived.open || Boolean(needle);
  const retry = () => {
    void (agents.isError ? agents.refetch() : list.refetch());
  };

  return (
    <Sheet onOpenChange={onOpenChange} open={open}>
      {/* A visible close action also works when the drawer fills a narrow screen. */}
      <SheetContent
        className="duet-face min-h-0 gap-0 overflow-hidden bg-duet-surface p-0 data-[side=left]:w-[min(400px,calc(100%-16px))] data-[side=left]:sm:max-w-[400px]"
        side="left"
      >
        <SheetHeader className="shrink-0 px-5 pt-5 pr-14 pb-3">
          <SheetTitle className="type-display font-semibold text-duet-ink">
            Conversaciones
          </SheetTitle>
          <SheetDescription className="type-sub text-duet-ink-2">
            Retoma un chat o abre un canal para otro tema.
          </SheetDescription>
        </SheetHeader>
        <div className="shrink-0 space-y-2 px-4 pb-3">
          <div className="relative">
            <IconSearch
              aria-hidden
              className="pointer-events-none absolute top-3 left-3 size-5 text-duet-ink-2"
            />
            <Input
              aria-label="Buscar conversaciones"
              className="h-11 rounded-xl border-duet-hair bg-duet-card pr-12 pl-10 text-duet-ink placeholder:text-duet-ink-2"
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Buscar por título o propósito"
              ref={searchInput}
              value={search}
            />
            {search ? (
              <button
                aria-label="Limpiar búsqueda"
                className="absolute top-0 right-0 grid size-11 place-items-center rounded-xl text-duet-ink-2 hover:text-duet-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-duet-accent"
                onClick={() => {
                  setSearch("");
                  searchInput.current?.focus();
                }}
                type="button"
              >
                <IconX aria-hidden className="size-4" />
              </button>
            ) : null}
          </div>
          {onNewChannel && bot ? (
            <button
              className={cn(
                ROW,
                "justify-center bg-duet-accent-soft text-duet-accent",
              )}
              onClick={onNewChannel}
              type="button"
            >
              <RowIcon name="plus" />
              Nuevo canal
            </button>
          ) : null}
        </div>
        <nav
          aria-label="Conversaciones y accesos"
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-4"
        >
          {!needle ? (
            <Link
              activeOptions={{ exact: true }}
              activeProps={{ className: "bg-duet-tile" }}
              className={TALL_ROW}
              onClick={close}
              to="/"
            >
              <span
                aria-hidden
                className="grid size-6 shrink-0 place-items-center text-duet-violet"
              >
                <IconStack2 size={24} stroke={1.9} />
              </span>
              <RowText line={EVERYTHING_LINE} name="Todo" wrap />
            </Link>
          ) : null}
          <div className="mt-2" data-testid="drawer-channels">
            {loading ? (
              <p className="type-sub px-3 py-4 text-duet-ink-2" role="status">
                Cargando conversaciones…
              </p>
            ) : null}
            {failed ? (
              <div className="px-3 py-3" role="alert">
                <p className="type-sub text-duet-red">
                  No se pudieron cargar las conversaciones.
                </p>
                <button
                  className="mt-1 min-h-11 rounded-lg px-2 font-medium text-duet-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-duet-accent disabled:opacity-50"
                  disabled={agents.isFetching || list.isFetching}
                  onClick={retry}
                  type="button"
                >
                  Reintentar
                </button>
              </div>
            ) : null}
            {!loading && !failed && !bot ? (
              <p className="type-sub px-3 py-4 text-duet-ink-2">
                Configura un asistente en Administrar para empezar a conversar.
              </p>
            ) : null}
            {!loading && !failed && bot && resultCount === 0 ? (
              <p className="type-sub px-3 py-4 text-duet-ink-2" role="status">
                {needle
                  ? "No hay conversaciones que coincidan. Prueba otro título o propósito."
                  : "Aún no hay conversaciones guardadas. Empieza en Chat o crea un canal."}
              </p>
            ) : null}
            {needle && resultCount > 0 ? (
              <p className="type-label px-3 pb-2 text-duet-ink-2" role="status">
                {resultCount === 1
                  ? "1 conversación encontrada"
                  : `${resultCount} conversaciones encontradas`}
              </p>
            ) : null}
            {current.length > 0 ? (
              <section aria-label="Canales activos">
                <h3 className="type-label px-3 pt-2 pb-1 font-medium text-duet-ink-2">
                  Canales
                </h3>
                <ul aria-label="Canales" className="flex flex-col">
                  {current.map((channel) => (
                    <li key={channel.id}>
                      <ChannelLink channel={channel} onOpen={close} />
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
            {earlier.length > 0 ? (
              <section
                aria-label="Historial de conversaciones"
                className="mt-4"
              >
                <h3 className="type-label px-3 pb-1 font-medium text-duet-ink-2">
                  Conversaciones anteriores
                </h3>
                <ul
                  aria-label="Conversaciones anteriores"
                  className="flex flex-col"
                >
                  {earlier.map((conversation) => (
                    <li key={conversation.id}>
                      <EarlierLink conversation={conversation} onOpen={close} />
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
            {away.length > 0 ? (
              <section className="mt-4">
                <h3>
                  <button
                    aria-controls={archived.id}
                    aria-expanded={showArchived}
                    className={ROW}
                    onClick={archived.toggle}
                    disabled={Boolean(needle)}
                    type="button"
                  >
                    <IconArchive aria-hidden />
                    Archivados
                    <IconChevronRight
                      aria-hidden
                      className={cn(
                        "ml-auto transition-transform motion-reduce:transition-none",
                        showArchived && "rotate-90",
                      )}
                    />
                  </button>
                </h3>
                <div hidden={!showArchived} id={archived.id}>
                  <ul aria-label="Canales archivados" className="flex flex-col">
                    {showArchived
                      ? away.map((channel) => (
                          <li
                            className="flex items-center gap-1"
                            key={channel.id}
                          >
                            {channel.dressed ? (
                              <ChannelLink
                                className="min-w-0 flex-1"
                                channel={channel}
                                onOpen={close}
                              />
                            ) : (
                              <EarlierLink
                                className="min-w-0 flex-1"
                                conversation={channel}
                                onOpen={close}
                              />
                            )}
                            <button
                              aria-label={`Desarchivar ${channel.dressed ? channel.name : titles.get(channel.id)}`}
                              className="type-label min-h-11 shrink-0 rounded-xl px-3 font-semibold text-duet-ink-2 outline-none transition-colors hover:bg-duet-tile focus-visible:ring-3 focus-visible:ring-duet-violet/40 disabled:opacity-50"
                              disabled={unarchive.isPending}
                              onClick={() =>
                                unarchive.mutate({
                                  id: channel.id,
                                  archived: false,
                                })
                              }
                              type="button"
                            >
                              Desarchivar
                            </button>
                          </li>
                        ))
                      : null}
                  </ul>
                </div>
                {unarchive.error ? (
                  <p
                    className="type-label px-3 py-2 text-duet-red"
                    role="alert"
                  >
                    No se pudo desarchivar la conversación. Inténtalo de nuevo.
                  </p>
                ) : null}
              </section>
            ) : null}
          </div>
          <div className="mt-2 flex shrink-0 flex-col border-duet-hair border-t pt-2">
            <h3>
              <button
                aria-controls={manage.id}
                aria-expanded={manage.open}
                className={ROW}
                onClick={manage.toggle}
                type="button"
              >
                <DuetIcon
                  className={cn(
                    "transition-transform motion-reduce:transition-none",
                    manage.open && "rotate-90",
                  )}
                  name="chevronRight"
                  size={22}
                />
                Administrar
                {/* Closed, the group would hide the Bots badge, so the badge rides on Manage instead. */}
                {manage.open ? null : <BotsNavBadge />}
              </button>
            </h3>
            <div className="flex flex-col" hidden={!manage.open} id={manage.id}>
              {MANAGE_PAGES.map((page) => (
                <Link
                  activeProps={{ className: "bg-duet-tile" }}
                  className={ROW}
                  key={page.label}
                  onClick={close}
                  to={page.to}
                >
                  <RowIcon name={page.icon} />
                  {page.label}
                  {page.badge}
                </Link>
              ))}
              {user?.role === "admin" ? (
                <Link
                  activeProps={{ className: "bg-duet-tile" }}
                  className={ROW}
                  onClick={close}
                  to="/admin"
                >
                  <RowIcon name="shieldLock" />
                  Administración
                </Link>
              ) : null}
            </div>
            <Link
              activeProps={{ className: "bg-duet-tile" }}
              className={ROW}
              onClick={close}
              to="/settings"
            >
              <RowIcon name="settings" />
              Configuración
            </Link>
            {capabilities?.localEvaluation === false ? (
              <button
                className={ROW}
                disabled={signOut.isPending}
                onClick={async () => {
                  await signOut.mutateAsync();
                  close();
                  await navigate({ to: "/sign" });
                }}
                type="button"
              >
                <RowIcon name="logout" />
                Cerrar sesión
              </button>
            ) : null}
          </div>
        </nav>
      </SheetContent>
    </Sheet>
  );
}

/** A name in the row's ink, and one line under it, cut short unless it is Everything's own. */
function RowText({
  name,
  line,
  wrap = false,
}: {
  name: string;
  line: string | null;
  wrap?: boolean;
}) {
  return (
    <span className="min-w-0 flex-1">
      <span
        title={name}
        className="block truncate font-medium text-[16px] text-duet-ink leading-[22px]"
      >
        {name}
      </span>
      {line ? (
        <span
          className={cn(
            "block text-[13px] text-duet-ink-2 leading-[17px]",
            wrap ? undefined : "truncate",
          )}
        >
          {line}
        </span>
      ) : null}
    </span>
  );
}

/** One channel: its disc, its name and its purpose. A conversation with several Bots opens its group. */
function ChannelLink({
  channel,
  onOpen,
  className,
}: {
  channel: DuetChannel;
  onOpen: () => void;
  className?: string;
}) {
  const body = (
    <>
      <ChannelGlyph colour={channel.colour} icon={channel.icon} size={24} />
      <RowText line={channel.purpose} name={channel.name} />
    </>
  );
  return channel.agentIds.length > 1 ? (
    <Link
      activeProps={{ className: "bg-duet-tile" }}
      className={cn(TALL_ROW, className)}
      onClick={onOpen}
      params={{ channelId: channel.id }}
      to="/group/$channelId"
    >
      {body}
    </Link>
  ) : (
    <Link
      activeProps={{ className: "bg-duet-tile" }}
      className={cn(TALL_ROW, className)}
      onClick={onOpen}
      params={{ channelId: channel.id }}
      to="/channels/$channelId"
    >
      {body}
    </Link>
  );
}

/**
 * A conversation from before channels, in its own history section: titled by its summary, else what the person
 * first asked in it, else what was last said (`conversationTitle`), and opened as the conversation
 * it is, at `/channel/<id>`, so opening it does not make it a channel.
 */
function EarlierLink({
  conversation,
  onOpen,
  className,
}: {
  conversation: DuetChannel;
  onOpen: () => void;
  className?: string;
}) {
  const agentId =
    conversation.agentIds.length === 1 ? conversation.agentIds[0] : undefined;
  const said = conversation.lastMessageAt !== null;
  const row = useRef<HTMLSpanElement>(null);
  const wanted = Boolean(
    !conversation.summary && conversation.threadId && agentId && said,
  );
  const onScreen = useOnScreen(row, wanted);
  const first = useQuery({
    ...firstMessageQueryOptions(
      conversation.threadId ?? "",
      agentId ?? "",
      said,
    ),
    enabled: wanted && onScreen,
  });
  const title = conversationTitle({
    summary: conversation.summary,
    firstMessage: first.data,
    lastMessage: conversation.lastMessage,
  });
  return (
    <Link
      activeProps={{ className: "bg-duet-tile" }}
      className={cn(ROW, "min-h-11 pl-3", className)}
      onClick={onOpen}
      params={{ channelId: conversation.id }}
      to="/channel/$channelId"
    >
      <span
        className="block min-w-0 flex-1 truncate font-normal text-[16px] text-duet-ink"
        ref={row}
        title={title}
      >
        {title}
      </span>
    </Link>
  );
}
