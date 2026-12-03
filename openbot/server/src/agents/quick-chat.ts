import {
  AbstractAgent,
  type BaseEvent,
  EventType,
  type RunAgentInput,
} from "@ag-ui/client";
import { selectedSkillSlugs } from "@openbot/shared/selected-skills";
import { readTaskBrief } from "@openbot/shared/task-brief";
import { from } from "rxjs";
import type { RuntimeModel } from "../copilot";
import { conversationalGreeting } from "./greeting";
import { workspaceFileCycle } from "./workspace-file-cycle";
import { asksForInfluencerReelPlan } from "./influencer-reel-plan";

function catalogLanguage(text: string): "es" | "en" | undefined {
  const prompt = text.normalize("NFD").replace(/\p{M}/gu, "").trim()
    .toLowerCase().replace(/^[¿¡]+|[.!?]+$/g, "");
  if (/^(?:(?:enlista|lista|enumera|muestra(?:me)?|dime cuales son) (?:a )?(?:todos )?(?:tus|los) agentes(?: subordinados| especialistas)?(?: que tienes)?|(?:que|cuales son tus) agentes(?: subordinados| especialistas)?(?: tienes)?)$/.test(prompt)) return "es";
  if (/^(?:list (?:all )?(?:your|the) (?:specialist |subordinate )?agents|what (?:specialist |subordinate )?agents do you have)$/.test(prompt)) return "en";
}

export function agentCatalogRequest(input: RunAgentInput) {
  const message = input.messages.at(-1);
  if (message?.role !== "user" || input.resume?.length || selectedSkillSlugs(input.context).length)
    return;
  const content = message.content;
  const text = typeof content === "string" ? content :
    content?.length === 1 && content[0]?.type === "text" ? content[0].text : "";
  return catalogLanguage(readTaskBrief(text) ?? text);
}

// The runtime starts a second, independent agent run to title a new thread. Answer only
// its one-user-message naming envelope; substantive and multi-message transcripts use normal naming.
function quickThreadTitle(input: RunAgentInput, prompt: string): string | undefined {
  const system = input.messages[0];
  if (input.messages.length !== 2 || system?.role !== "system" ||
    typeof system.content !== "string" ||
    !system.content.startsWith("You generate short, specific conversation titles.\n") ||
    prompt.length > 700) return;
  const prefix = "Conversation:\n\nuser: ";
  const suffix = '\n\nGenerate a short title for the conversation above. Return JSON only in this exact shape: {"title":"..."}. Do not answer the conversation.';
  if (!prompt.startsWith(prefix) || !prompt.endsWith(suffix)) return;
  const body = prompt.slice(prefix.length, -suffix.length);
  let content: unknown = body;
  if (body.startsWith("[")) {
    try { content = JSON.parse(body); } catch { return; }
  }
  const greeting = conversationalGreeting(content);
  if (greeting) return JSON.stringify({ title: greeting.title });
  const text = typeof content === "string" ? content :
    Array.isArray(content) && content.length === 1 && content[0]?.type === "text" ? content[0].text : "";
  if (workspaceFileCycle(text)) return JSON.stringify({ title: "Prueba de operaciones de archivo" });
  if (asksForInfluencerReelPlan(text)) return JSON.stringify({ title: "Plan para un reel de Influencer" });
  const catalog = catalogLanguage(readTaskBrief(text) ?? text);
  if (catalog) return JSON.stringify({ title: catalog === "es" ? "Agentes especialistas" : "Specialist agents" });
}

/** Only full, self-contained messages qualify. A greeting followed by a task stays a task. */
export function quickChatReply(
  input: RunAgentInput,
  model: RuntimeModel,
): string | undefined {
  const message = input.messages.at(-1);
  if (message?.role !== "user" || input.resume?.length || selectedSkillSlugs(input.context).length)
    return undefined;

  const content = message.content;
  const text =
    typeof content === "string"
      ? content
      : content?.length === 1 && content[0]?.type === "text"
        ? content[0].text
        : "";
  const title = quickThreadTitle(input, text);
  if (title) return title;
  if (!text || text.length > 120) return undefined;
  const greeting = conversationalGreeting(text);
  if (greeting) return greeting.reply;

  const prompt = text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .trim()
    .replace(/^[¿¡]+|[.!?]+$/g, "")
    .trim();

  if (/^(?:gracias|muchas gracias|mil gracias)$/.test(prompt))
    return "¡De nada!";
  if (/^(?:thanks|thank you|thanks a lot)$/.test(prompt))
    return "You're welcome!";

  const spanish =
    /^(?:que|cual) modelo (?:usas|utilizas|estas usando|estas utilizando)$/.test(prompt) ||
    /^cual es (?:tu|el) modelo$/.test(prompt);
  const english =
    /^(?:what|which) model (?:are you using|do you use|is this)$/.test(prompt) ||
    /^what is your model$/.test(prompt);
  if (!spanish && !english) return undefined;

  if (model.plan) {
    const plan = model.plan.provider === "chatgpt" ? "ChatGPT" : "Claude";
    return spanish
      ? `Este chat está configurado para usar el plan de ${plan}. El modelo exacto lo selecciona ese servicio.`
      : `This chat is configured to use the ${plan} plan. That service selects the exact model.`;
  }
  return spanish
    ? `El modelo configurado para responder en este chat es ${model.vertex?.model ?? model.defaultModel}.`
    : `The model configured to answer in this chat is ${model.vertex?.model ?? model.defaultModel}.`;
}

/** Emit a normal AG-UI turn so the runtime saves and replays the answer with the chat. */
export class QuickChatAgent extends AbstractAgent {
  constructor(
    identity: { agentId: string; description: string },
    private readonly reply: string,
    private readonly receipt?: { name: string; args: Record<string, unknown>; result: string },
    private readonly deliveredMessageId?: string,
  ) {
    super(identity);
  }

  run({ threadId, runId }: RunAgentInput) {
    const messageId = this.deliveredMessageId ?? crypto.randomUUID();
    const toolCallId = crypto.randomUUID();
    const receipt: BaseEvent[] = this.receipt ? [
      { type: EventType.TOOL_CALL_START, toolCallId, toolCallName: this.receipt.name },
      { type: EventType.TOOL_CALL_ARGS, toolCallId, delta: JSON.stringify(this.receipt.args) },
      { type: EventType.TOOL_CALL_END, toolCallId },
      { type: EventType.TOOL_CALL_RESULT, toolCallId, messageId: crypto.randomUUID(), role: "tool", content: this.receipt.result },
    ] : [];
    return from([
      { type: EventType.RUN_STARTED, threadId, runId },
      ...receipt,
      { type: EventType.TEXT_MESSAGE_START, messageId, role: "assistant" },
      { type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta: this.reply },
      { type: EventType.TEXT_MESSAGE_END, messageId },
      { type: EventType.RUN_FINISHED, threadId, runId },
    ] satisfies BaseEvent[]);
  }
}
