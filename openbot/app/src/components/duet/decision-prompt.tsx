import type { ComponentProps, ReactNode } from "react";
import { AgentChatBubble } from "@/components/channels/chat-speaker";
import { decisionLanguage } from "@/lib/plugins/chat-activity";
import { cn } from "@/lib/utils";

/** Stacked choices keep the complete label visible, including on narrow screens. */
export function PillButton({
  children,
  primary = false,
  className,
  ...props
}: ComponentProps<"button"> & { primary?: boolean }) {
  return (
    <button
      className={cn(
        "type-row inline-flex min-h-[46px] w-full min-w-0 items-center justify-center rounded-full px-4 py-2.5 font-semibold transition-[filter,transform,opacity,background-color] focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-duet-violet/40 active:scale-[0.98] disabled:opacity-50",
        primary
          ? "bg-duet-black text-duet-on-black hover:brightness-125"
          : "bg-duet-card text-duet-ink shadow-[inset_0_0_0_1px_var(--duet-hair)] hover:bg-duet-tile",
        className,
      )}
      type="button"
      {...props}
    >
      {children}
    </button>
  );
}

export function DecisionPrompt({ actor, question, children, status, error, className, ...props }: ComponentProps<"div"> & {
  actor?: string;
  question: string;
  status?: string | null;
  error?: string | null;
  children?: ReactNode;
}) {
  return (
    <div {...props} className={cn("min-w-0 max-w-xl",className)}>
      <AgentChatBubble role={actor} final>
        <div className="space-y-3">
          <p className="type-row whitespace-pre-wrap [overflow-wrap:anywhere] font-medium">{decisionLanguage(question)}</p>
          {status ? <p className="type-sub" role="status">{decisionLanguage(status)}</p> :
            children && <div className="flex flex-col items-stretch gap-2">{children}</div>}
          {error && <p className="type-label" role="alert">{decisionLanguage(error)}</p>}
        </div>
      </AgentChatBubble>
    </div>
  );
}
