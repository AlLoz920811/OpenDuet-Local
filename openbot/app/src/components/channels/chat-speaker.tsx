import type { ReactNode } from "react";
import { agentColorStyle } from "@/components/agents/agent-role-label";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { useConversation } from "@/lib/copilot/conversation";
import { isOrchestrator, roleName } from "@/lib/plugins/agent-names";
import { useTaskLabel } from "./chat-task-label";
import { chatServiceLanguage } from "@/lib/plugins/chat-activity";

export function ChatSpeakerName({ children }: { children: ReactNode }) {
  return (
    <p data-slot="chat-speaker" className="chat-actor-ink type-caption mx-1 break-words font-bold">
      {children}
    </p>
  );
}

export function AgentChatBubble({ role, final, animate, toolState, children }: {
  role?: string;
  final?: boolean;
  animate?: boolean;
  toolState?: string;
  children: ReactNode;
}) {
  const conversation = useConversation();
  const speaker = role ?? conversation?.authorRole ?? "orchestrator";
  const name = (role ? undefined : conversation?.authorName) ?? roleName(speaker);
  const label = useTaskLabel(isOrchestrator(speaker) ? "Orquestador" : chatServiceLanguage(name),isOrchestrator(speaker));
  return (
    <Bubble variant="muted" className="max-w-full" style={agentColorStyle(speaker)}
      data-chat-agent={speaker} data-agent-progress={final || toolState ? undefined : speaker}
      data-tool-actor={toolState ? speaker : undefined} data-tool-state={toolState}
      data-agent-final={final || undefined} data-reply-enter={animate || undefined}>
      {!label && !isOrchestrator(speaker) && <ChatSpeakerName>{chatServiceLanguage(name)}</ChatSpeakerName>}
      <BubbleContent className="duet-face type-message rounded-[var(--duet-radius-bubble)] px-4 py-3 text-duet-ink">
        {label && <ChatSpeakerName>{label}</ChatSpeakerName>}
        {children}
      </BubbleContent>
    </Bubble>
  );
}
