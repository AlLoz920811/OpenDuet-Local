import { Link } from "@tanstack/react-router";
import { motion } from "motion/react";
import { DuetIcon, type DuetIconName } from "@/components/duet/icons";
import { DURATION, EASE_OUT } from "@/lib/motion";
import { useReducedMotionPreference } from "@/lib/reduced-motion";
import { cn } from "@/lib/utils";

export type ShellTab = "chat" | "tasks" | "make";

const TABS: {
  id: ShellTab;
  to: "/" | "/tasks" | "/make";
  icon: DuetIconName;
  label: string;
}[] = [
  { id: "chat", to: "/", icon: "chat", label: "Chat" },
  { id: "tasks", to: "/tasks", icon: "repeat", label: "Tareas programadas" },
  { id: "make", to: "/make", icon: "sparkle", label: "Crear" },
];

const DESKTOP_SHORTCUTS = [
  { id: "agents", to: "/agents", icon: "agents", label: "Agentes" },
  { id: "usage", to: "/usage", icon: "activity", label: "Consumo" },
  {
    id: "skills",
    to: "/capabilities/skills",
    icon: "box",
    label: "Habilidades",
  },
  {
    id: "memory",
    to: "/capabilities/memory",
    icon: "bulb",
    label: "Memoria",
  },
  { id: "connections", to: "/connections", icon: "plug", label: "Conexiones" },
  { id: "settings", to: "/settings", icon: "settings", label: "Configuración" },
] as const;

export type ShellSection = ShellTab | (typeof DESKTOP_SHORTCUTS)[number]["id"];

export function shortcutForPath(pathname: string) {
  const path = pathname.replace(/\/+$/, "");
  // Historical conversations keep their page header, with Chat selected in the sidebar.
  if (/^\/(channel|group)\/[^/]+$/.test(path)) return "chat";
  if (
    path === "/admin" ||
    path.startsWith("/admin/") ||
    path === "/bots" ||
    path.startsWith("/bots/")
  )
    return "settings";
  return (
    DESKTOP_SHORTCUTS.find(({ to }) => to === path || path.startsWith(`${to}/`))
      ?.id ?? null
  );
}

const NAV_ITEMS = [
  ...TABS,
  ...DESKTOP_SHORTCUTS.map((item) => ({ ...item, desktopOnly: true })),
];

/**
 * Which tab a path belongs to, or null for a page pushed over the app. Something open over the
 * Make grid (`/make/<id>`) is still the Make tab, and a task over Tasks is still Tasks. A channel
 * (`/channels/<id>`) is a conversation like Chat's, under Chat's tab. A conversation opened from
 * the menu (`/channel/<id>`) is not Chat: it is a page, with a back disc and no tab bar
 * (parity-spec 2.9).
 */
export function tabForPath(pathname: string): ShellTab | null {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === "/") return "chat";
  // A channel is a conversation like Chat's, under the same header and tab bar.
  if (/^\/channels\/[^/]+$/.test(path)) return "chat";
  // A task opens over the Tasks list, so the list's tab stays current under it.
  if (
    path === "/routines" ||
    path === "/tasks" ||
    /^\/tasks\/[^/]+$/.test(path)
  )
    return "tasks";
  if (path === "/make" || /^\/make\/[^/]+$/.test(path)) return "make";
  return null;
}

/** Main navigation. Scheduled tasks do not include badges from unrelated work or suggestions. */
export function TabBar({
  current,
  desktopOnly = false,
  onMenu,
  menuOpen = false,
}: {
  current: ShellSection | null;
  desktopOnly?: boolean;
  onMenu?: () => void;
  menuOpen?: boolean;
}) {
  const reduced = useReducedMotionPreference();
  return (
    <nav
      aria-label="Navegación principal"
      data-main-navigation=""
      className={cn(
        "duet-face absolute inset-x-0 bottom-[22px] z-20 mx-auto flex h-16 w-[344px] max-w-[calc(100%-32px)] gap-1 rounded-2xl border border-duet-hair bg-duet-card p-1 lg:static lg:mx-0 lg:h-auto lg:min-h-0 lg:w-full lg:max-w-none lg:flex-col lg:gap-1.5 lg:overflow-y-auto lg:p-3",
        desktopOnly && "max-lg:hidden",
      )}
    >
      {NAV_ITEMS.map((tab) => {
        const on = tab.id === current;

        return (
          <Link
            /*
             * What is announced is what is drawn: the tab `current` names carries aria-current. The
             * router sets it on its own active link too. Only Tasks and Make stay active on their
             * child pages.
             */
            activeOptions={{ exact: tab.id !== "tasks" && tab.id !== "make" }}
            aria-current={on ? "page" : undefined}
            aria-label={tab.label}
            className={cn(
              "relative isolate flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-duet-accent lg:min-h-11 lg:flex-none lg:flex-row lg:justify-start lg:gap-3 lg:px-3 lg:py-2",
              on
                ? "text-duet-accent"
                : "text-duet-ink-2 hover:bg-duet-tile hover:text-duet-ink",
              "desktopOnly" in tab && "max-lg:hidden",
            )}
            key={tab.id}
            to={tab.to}
          >
            {on ? (
              <motion.span
                aria-hidden
                className="-z-10 absolute inset-0 rounded-xl bg-duet-accent-soft"
                data-tab-capsule=""
                layoutId={reduced ? undefined : "duet-tab-capsule"}
                transition={{ duration: DURATION.enter, ease: EASE_OUT }}
              />
            ) : null}
            <DuetIcon
              className="shrink-0"
              name={tab.icon}
              size={20}
              stroke={on ? 2.1 : 1.9}
            />
            <span
              className={cn(
                "type-caption lg:type-sub",
                on ? "font-semibold" : "font-medium",
              )}
            >
              {tab.label}
            </span>
          </Link>
        );
      })}
      {onMenu ? (
        <button
          aria-expanded={menuOpen}
          className="type-sub mt-auto hidden min-h-11 shrink-0 items-center gap-3 rounded-xl px-3 py-2 text-left text-duet-ink-2 transition-colors hover:bg-duet-tile hover:text-duet-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-duet-accent lg:flex"
          onClick={onMenu}
          type="button"
        >
          <DuetIcon name="chat" size={20} />
          Conversaciones
        </button>
      ) : null}
    </nav>
  );
}
