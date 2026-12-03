import { createContext, type ReactNode, useContext } from "react";
import { agentColorStyle } from "@/components/agents/agent-role-label";
import { DuetIcon } from "@/components/duet/icons";
import { useConversation } from "@/lib/copilot/conversation";
import { cn } from "@/lib/utils";

export const HideToolReceipt = createContext(false);

/**
 * One line for one thing a Bot did.
 *
 * Every tool call in the transcript draws through this, so a browser action, an MCP call and a
 * refusal read as the same kind of event. Detail stays behind a disclosure so the transcript keeps a
 * single-line action rhythm.
 *
 * While it is still running the text shimmers, which is the only signal that the Bot is working on
 * something with nothing to show yet.
 */
export function ToolLine({
  icon,
  label,
  detail,
  running,
  waiting,
  refused,
  failed,
  declined,
  children,
}: {
  /** Drawn before the label, small and muted. A group of steps puts its kinds here. */
  icon?: ReactNode;
  /** What was done, in a couple of words: "Searched Slack", "Filled in", "Read the page". */
  label: string;
  /** What it was done to. Muted, and truncated rather than wrapped. */
  detail?: string;
  running?: boolean;
  /** The action is awaiting input or ended without a confirmed result. */
  waiting?: boolean;
  /** A policy or a boundary said no. Final: nothing the Bot does differently will help. */
  refused?: boolean;
  /** It was permitted and did not work. A different request might. */
  failed?: boolean;
  /** The person said no on its card, so it was not done. Their decision, not a failure. */
  declined?: boolean;
  /** Shown when the line is expanded. Without it the line is not expandable. */
  children?: ReactNode;
}) {
  const actor = useConversation()?.authorRole ?? "orchestrator";
  if (useContext(HideToolReceipt)) return null;

  const text = (
    <span className="chat-tool-line duet-face inline-flex min-w-0 max-w-full items-center gap-[7px] rounded-lg px-2 py-1 text-white"
      data-tool-actor={actor} style={agentColorStyle(actor)}>
      <span aria-hidden className="shrink-0">
        <DuetIcon name="wrench" size={14} />
      </span>
      <span
        className={cn(
          "type-sub inline-flex min-w-0 items-baseline gap-1.5 font-medium",
          running && "tool-line-running",
          waiting && "flex-wrap gap-y-0 py-1",
        )}
      >
        {/* Cut with an ellipsis rather than run past its row: a summary can be long. */}
        <span className={cn("min-w-0", waiting ? "break-words" : "truncate")}>
          {declined
            ? `Rechazó: ${label}`
            : refused
              ? `Bloqueado: ${label}`
              : failed
                ? `${label}, no funcionó`
                : label}
        </span>
        {detail ? (
          <span
            className={cn(
              "min-w-0 font-medium",
              waiting ? "break-words" : "truncate",
            )}
          >
            {detail}
          </span>
        ) : null}
      </span>
      {icon ? (
        <span className="shrink-0 self-center">{icon}</span>
      ) : null}
    </span>
  );

  if (!children) return <div className="pl-1">{text}</div>;

  return (
    <details className="tool-line min-w-0 pl-1">
      {/*
       * The summary IS the line. No marker of its own: the chevron after the label says it opens.
       */}
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1.5 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        {text}
        <span
          aria-hidden
          className="tool-line-chevron shrink-0 text-duet-ink-3 text-xs transition-transform"
        >
          ▸
        </span>
      </summary>
      {/*
       * Indented to the label, past the hook and the glyph, so the detail reads as belonging to it.
       */}
      <div className="mt-2 ml-[45px] max-h-80 overflow-auto border-duet-hair border-l pl-3 type-caption text-duet-ink-2 [&_h1]:text-sm [&_h2]:text-xs [&_h3]:text-xs [&_h4]:text-xs [&_h1]:font-medium [&_h2]:font-medium [&_h3]:font-medium">
        {children}
      </div>
    </details>
  );
}
