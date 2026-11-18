import { ChatMarkdown } from "./chat-markdown";

/** One continuous reply, updated in place as the agent sends Markdown. */
export function AgentReply({
  text,
  streaming = false,
}: {
  text: string;
  streaming?: boolean;
}) {
  return (
    <div
      aria-busy={streaming || undefined}
      data-slot="agent-reply"
      className="duet-face type-message w-full min-w-0 text-duet-ink [&>div]:space-y-3 [&_ol]:list-outside [&_ol]:pl-5 [&_ul]:list-outside [&_ul]:pl-5 [&_li]:py-0.5"
    >
      <ChatMarkdown text={text} streaming={streaming} />
    </div>
  );
}
