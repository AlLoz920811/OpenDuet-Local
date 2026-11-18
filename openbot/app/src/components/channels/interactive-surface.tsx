import {
  IconArrowsMaximize,
  IconPictureInPicture,
  IconX,
} from "@tabler/icons-react";
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type View = "inline" | "fullscreen" | "floating";

/** The popover top layer lets the same widget stay mounted when it moves out of the transcript. */
export function InteractiveSurface({
  children,
  title,
}: {
  children: ReactNode;
  title: string;
}) {
  const [view, setView] = useState<View>("inline");
  const surface = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const expanded = view !== "inline";
  const supported =
    typeof HTMLElement !== "undefined" &&
    typeof HTMLElement.prototype.showPopover === "function";

  useLayoutEffect(() => {
    if (expanded) {
      surface.current?.showPopover();
      close.current?.focus();
    }
  }, [expanded]);

  useEffect(() => {
    if (!expanded) return;
    function onEscape(event: KeyboardEvent) {
      if (event.key === "Escape" && surface.current?.matches(":popover-open")) {
        surface.current.hidePopover();
        setView("inline");
        requestAnimationFrame(() => opener.current?.focus());
      }
    }
    window.addEventListener("keydown", onEscape);
    return () => window.removeEventListener("keydown", onEscape);
  }, [expanded]);

  return (
    <div className="min-w-0">
      <div
        aria-label={expanded ? title : undefined}
        className={cn(
          "min-w-0",
          expanded &&
            "fixed m-0 overflow-y-auto overscroll-contain border-border bg-background text-foreground",
          view === "fullscreen" &&
            "inset-0 h-dvh w-full border-0 px-4 pb-6 sm:px-8",
          view === "floating" &&
            "inset-auto top-3 right-3 max-h-[70dvh] w-[min(28rem,calc(100vw-1.5rem))] rounded-xl border px-3 pb-3 shadow-lg",
        )}
        data-slot="interactive-surface"
        data-view={view}
        popover={expanded ? "manual" : undefined}
        ref={surface}
        role={expanded ? "region" : undefined}
      >
        {supported && (
          <div
            aria-label={`Vistas de ${title}`}
            className={cn(
              "flex flex-wrap items-center justify-end gap-1",
              expanded &&
                "sticky top-0 z-10 border-border border-b bg-background py-2",
            )}
            role="group"
          >
            {expanded ? (
              <Button
                onClick={() => {
                  surface.current?.hidePopover();
                  setView("inline");
                  requestAnimationFrame(() => opener.current?.focus());
                }}
                ref={close}
                size="sm"
                variant="ghost"
              >
                <IconX /> Volver al chat
              </Button>
            ) : (
              <>
                <Button
                  onClick={(event) => {
                    opener.current = event.currentTarget;
                    setView("fullscreen");
                  }}
                  size="sm"
                  variant="ghost"
                >
                  <IconArrowsMaximize /> Ampliar
                </Button>
                <Button
                  onClick={(event) => {
                    opener.current = event.currentTarget;
                    setView("floating");
                  }}
                  size="sm"
                  variant="ghost"
                >
                  <IconPictureInPicture /> Flotar
                </Button>
              </>
            )}
          </div>
        )}
        <div
          className={cn(
            "min-w-0",
            view === "fullscreen" && "mx-auto max-w-5xl py-3",
          )}
        >
          {children}
        </div>
      </div>
    </div>
  );
}
