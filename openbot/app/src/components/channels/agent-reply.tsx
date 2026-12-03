import { AgentChatBubble } from "./chat-speaker";
import { ChatMarkdown } from "./chat-markdown";

/** One continuous reply, updated in place as the agent sends Markdown. */
export function AgentReply({
  animate = false,
  text,
  streaming = false,
}: {
  animate?: boolean;
  text: string;
  streaming?: boolean;
}) {
  return (
    <AgentChatBubble final animate={animate}>
      <div aria-busy={streaming || undefined} data-slot="agent-reply">
        <ChatMarkdown text={text} streaming={streaming} />
      </div>
    </AgentChatBubble>
  );
}
