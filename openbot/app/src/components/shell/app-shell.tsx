import { useNavigate, useRouterState } from "@tanstack/react-router";
import {
  type ReactNode,
  type RefObject,
  type TouchEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { AttentionNotifier } from "@/components/bot-profile/attention";
import { SelfHostBanner } from "@/components/layout/self-host-banner";
import { useChannelEvents } from "@/lib/channels/use-channel-events";
import { useDuetChannels } from "@/lib/duet-channels/use-channel";
import { cn } from "@/lib/utils";
import { ChannelSheet } from "./channel-sheet";
import {
  ChatPresenceProvider,
  useChatServerBusy,
  useServerWork,
} from "./chat-presence";
import { FinishedForYou } from "./finished-for-you";
import { PageHeader, ShellHeader, useBack } from "./header";
import { MenuSheet } from "./menu-sheet";
import { PageChromeProvider, usePageChromeState } from "./page-chrome";
import {
  type ShellSection,
  shortcutForPath,
  TabBar,
  tabForPath,
} from "./tab-bar";

/**
 * Desktop navigation remains available on every app page. Chat, Tasks and Make also have a
 * bottom bar on small screens; secondary pages keep Back and a menu instead, leaving room for forms.
 */
export function AppShell({ children }: { children: ReactNode }) {
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const tab = tabForPath(pathname);
  const section = tab ?? shortcutForPath(pathname);
  const [menuOpen, setMenuOpen] = useState(false);
  // New channel, pressed in the menu: the sheet stands on its own once the menu has closed.
  const [newChannel, setNewChannel] = useState(false);
  const { bot } = useDuetChannels();
  const navigate = useNavigate();
  // Any navigation closes the menu, including a conversation picked from inside it.
  const [shownPath, setShownPath] = useState(pathname);
  if (shownPath !== pathname) {
    setShownPath(pathname);
    setMenuOpen(false);
  }
  // One socket for the app: it keeps the conversation list and its working dots live.
  useChannelEvents();
  // Work the server runs in Chat that this screen did not start, for the pill and the orb.
  const chat = useChatServerBusy(tab === "chat");
  const chatServerWork = useServerWork(chat.busy, chat.threadId);
  const content = tab ? (
    <>
      <ShellHeader
        floating
        menuOpen={menuOpen}
        onMenu={() => setMenuOpen(true)}
      />
      <main className="flex min-h-0 flex-1 flex-col">{children}</main>
    </>
  ) : (
    <PageChromeProvider>
      <PageColumn menuOpen={menuOpen} onMenu={() => setMenuOpen(true)}>
        {children}
      </PageColumn>
    </PageChromeProvider>
  );

  return (
    <ChatPresenceProvider serverWork={chatServerWork}>
      {/* `duet-touch`: every control drawn in the shell is a 44px target (styles.css). */}
      <div className="duet-touch flex h-svh flex-col overflow-hidden bg-duet-surface">
        <AttentionNotifier />
        <FinishedForYou />
        <SelfHostBanner />
        <NavigationWorkspace
          current={section}
          showBottomBar={tab !== null}
          menuOpen={menuOpen}
          onMenu={() => setMenuOpen(true)}
        >
          {content}
        </NavigationWorkspace>
        <MenuSheet
          onNewChannel={() => {
            setMenuOpen(false);
            setNewChannel(true);
          }}
          onOpenChange={setMenuOpen}
          open={menuOpen}
        />
        {newChannel && bot ? (
          <ChannelSheet
            botId={bot.id}
            onClose={() => setNewChannel(false)}
            onSaved={(channel) => {
              setNewChannel(false);
              void navigate({
                to: "/channels/$channelId",
                params: { channelId: channel.id },
              });
            }}
          />
        ) : null}
      </div>
    </ChatPresenceProvider>
  );
}

/** The tab bar's distance from the foot of its column. */
const TAB_BAR_GAP = 22;

const WORKSPACE =
  "duet-face relative flex min-h-0 w-full flex-1 flex-col bg-(--duet-workspace) text-duet-ink [--duet-workspace:var(--duet-surface)] md:overflow-clip md:rounded-2xl md:ring-1 md:ring-duet-hair md:[--duet-workspace:var(--duet-card)]";

/**
 * On smaller screens the floating navigation overlaps the content, so screens reserve its
 * measured height. On desktop the grid gives navigation its own column.
 */
function NavigationWorkspace({
  children,
  current,
  showBottomBar,
  onMenu,
  menuOpen,
}: {
  children: ReactNode;
  current: ShellSection | null;
  showBottomBar: boolean;
  onMenu: () => void;
  menuOpen: boolean;
}) {
  const layout = useRef<HTMLDivElement>(null);
  useTabSpace(layout);
  return (
    <div
      className={cn(
        "relative mx-auto flex min-h-0 w-full flex-1 flex-col lg:my-4 lg:grid lg:max-w-6xl lg:grid-cols-[12rem_minmax(0,1fr)] lg:gap-4 lg:px-6",
        showBottomBar && "max-w-2xl [--duet-tab-space:86px] md:my-4",
      )}
      ref={layout}
    >
      <TabBar
        current={current}
        desktopOnly={!showBottomBar}
        menuOpen={menuOpen}
        onMenu={onMenu}
      />
      <div
        className={
          showBottomBar
            ? cn(WORKSPACE, "lg:[--duet-tab-space:0px]")
            : "flex min-h-0 flex-1 flex-col lg:overflow-clip lg:rounded-2xl lg:bg-duet-card lg:ring-1 lg:ring-duet-hair lg:[--duet-workspace:var(--duet-card)]"
        }
      >
        {children}
      </div>
    </div>
  );
}

/**
 * Keep the bottom navigation inset at the bar's real height plus its gap from the edge.
 *
 * MEASURED, NOT WRITTEN DOWN. It was a fixed 86px (a 64px bar and its 22px gap), but the bar's
 * height is in rem and follows the person's text size: at 200% it is 128px tall, and a fixed inset
 * left it lying over Chat's composer, so nobody could type. The 86px in the class is only the first
 * paint, before the bar has been measured.
 */
export function useTabSpace(column: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const host = column.current;
    const bar = host?.querySelector<HTMLElement>("nav[data-main-navigation]");
    if (!host || !bar) return;
    const apply = () =>
      host.style.setProperty(
        "--duet-tab-space",
        `${Math.ceil(bar.getBoundingClientRect().height) + TAB_BAR_GAP}px`,
      );
    apply();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(apply);
    observer.observe(bar);
    return () => observer.disconnect();
  }, [column]);
}

/**
 * A conversation opened from the menu stays centered; a configuration page keeps its own width.
 * With no tab bar to clear, `--duet-tab-space` only accounts for the bottom safe area.
 */
function PageColumn({
  children,
  onMenu,
  menuOpen,
}: {
  children: ReactNode;
  onMenu: () => void;
  menuOpen: boolean;
}) {
  const chrome = usePageChromeState();
  const swipe = useEdgeSwipeBack();
  return (
    <div
      onTouchEnd={swipe.onTouchEnd}
      onTouchStart={swipe.onTouchStart}
      className={
        chrome?.column === "phone"
          ? cn(
              WORKSPACE,
              "mx-auto max-w-2xl [--duet-tab-space:max(env(safe-area-inset-bottom),12px)] md:my-4",
            )
          : "duet-face relative flex min-h-0 w-full flex-1 flex-col text-duet-ink"
      }
    >
      <PageHeader onMenu={onMenu} menuOpen={menuOpen} />
      <main className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {children}
      </main>
    </div>
  );
}

/** How near the left edge a swipe has to start, and how far right it has to travel, to go back. */
const EDGE_PX = 24;
const SWIPE_PX = 64;

/**
 * Back on a swipe in from the left edge (parity-spec 2.9), as the back disc does: a touch that starts
 * within 24px of the page's left edge and travels at least 64px right, more across than down.
 */
export function useEdgeSwipeBack() {
  const back = useBack();
  const start = useRef<{ x: number; y: number } | null>(null);
  return {
    onTouchStart: (event: TouchEvent<HTMLElement>) => {
      const touch = event.touches[0];
      const left = event.currentTarget.getBoundingClientRect().left;
      start.current =
        touch && event.touches.length === 1 && touch.clientX - left <= EDGE_PX
          ? { x: touch.clientX, y: touch.clientY }
          : null;
    },
    onTouchEnd: (event: TouchEvent<HTMLElement>) => {
      const from = start.current;
      start.current = null;
      const touch = event.changedTouches[0];
      if (!from || !touch) return;
      const across = touch.clientX - from.x;
      const down = Math.abs(touch.clientY - from.y);
      if (across >= SWIPE_PX && down < across / 2) back();
    },
  };
}
