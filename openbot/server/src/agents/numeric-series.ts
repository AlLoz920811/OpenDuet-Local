import type { RunAgentInput } from "@ag-ui/client";
import { selectedSkillSlugs } from "@openbot/shared/selected-skills";
import { scopedInput } from "./conversation-scope";

export const SERIES_COMMAND = "computer_run_command";
type Delivery = { destination: "chat" | "page"; count?: number };

/** Route self-contained requests for a numeric list. Leave explanations, attachments and mixed work to normal routing. */
export function seriesDelivery(input: RunAgentInput): Delivery | undefined {
  if (input.resume?.length || selectedSkillSlugs(input.context).length) return;
  const message = input.messages.findLast((item) => item.role === "user");
  const content = message?.content;
  const text =
    typeof content === "string"
      ? content
      : content?.length === 1 && content[0]?.type === "text"
        ? content[0].text
        : "";
  const request = text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  if (
    !request ||
    request.length > 360 ||
    !/\b(?:fibonacci|lucas|numeros primos|prime numbers|(?:sucesion|progresion|secuencia) de (?:numeros )?enteros|integer sequence)\b/.test(
      request,
    ) ||
    !/\b(?:reproduce|dame|escribe|enumera|lista|enlista|muestra(?:me)?|calcula|genera|crea|haz|entrega|quiero|give|list|show|calculate|create|generate|make|print)\b/.test(
      request,
    ) ||
    !/\d/.test(request) ||
    /\b(?:explica\w*|explain|demuestra|prove|codigo|code|script|algoritmo|algorithm|archivo|file|csv|pdf|excel|grafica|chart|tabla|table|envia|send|edita|actualiza|update|correo|outlook|drive|adjunto|attachment|sin\b[^.,;!?]{0,50}\b(?:herramientas?|python|terminal|comandos?)|no (?:uses?|utilices|ejecutes)|without|don't|do not)\b/.test(
      request,
    )
  )
    return;
  const positive = request.replace(
    /\bsin (?:crear |guardar )?(?:una? )?(?:pagina|documento)\b/g,
    "",
  );
  const destination = /\b(?:pagina|page|documento|document)\b/.test(positive)
    ? "page"
    : "chat";
  const count =
    request.match(
      /\b(\d+)\s+(?:primeros?\s+)?(?:terminos|numeros|terms|numbers|elementos)\b/,
    )?.[1] ?? request.match(/\bhasta el elemento\s+(\d+)\b/)?.[1];
  return { destination, ...(count ? { count: Number(count) } : {}) };
}

/** Keep the command and its receipt paired when preparing the numeric result. */
export function seriesInput(
  input: RunAgentInput,
  callable: ReadonlySet<string>,
  frontend: readonly string[],
) {
  const prepared = scopedInput(input, new Set([...callable, SERIES_COMMAND]));
  return {
    ...prepared,
    tools: input.tools.filter((tool) => frontend.includes(tool.name)),
  };
}

/** Read only the last successful Python receipt in this user turn. Keep digits as strings. */
export function completedSeries(
  input: RunAgentInput,
  delivery: Delivery,
): string[] | undefined {
  const last = input.messages.at(-1);
  if (last?.role !== "tool" || typeof last.content !== "string") return;
  const turn = input.messages.slice(
    input.messages.findLastIndex((message) => message.role === "user") + 1,
  );
  const parent = turn.find(
    (message) =>
      message.role === "assistant" &&
      message.toolCalls?.some(
        (call) =>
          call.id === last.toolCallId && call.function.name === SERIES_COMMAND,
      ),
  );
  if (parent?.role !== "assistant" || parent.toolCalls?.length !== 1)
    return;
  try {
    const args = JSON.parse(parent.toolCalls[0].function.arguments);
    if (
      typeof args.command !== "string" ||
      !/^\s*python(?:3)?\s/.test(args.command)
    )
      return;
    const raw = JSON.parse(last.content);
    const result = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (
      result?.exitCode !== 0 ||
      result.refused ||
      result.ok === false ||
      result.timedOut ||
      result.truncated ||
      result.stderr?.trim() ||
      typeof result.stdout !== "string" ||
      result.stdout.length > 60_000
    )
      return;
    const stdout = result.stdout.trim();
    if (!/^-?\d+(?:[,\s]+-?\d+)*$/.test(stdout)) return;
    const values = stdout.split(/[,\s]+/);
    if (delivery.count !== undefined && values.length !== delivery.count)
      return;
    return values;
  } catch {
    return;
  }
}

/** Group values at their boundaries so chat wraps and page text stays under its 2,000-character limit. */
export function seriesParagraphs(values: string[]) {
  const groups: string[] = [];
  const groupSize = Math.max(10, Math.ceil(values.length / 36));
  let group = "";
  let count = 0;
  for (const value of values) {
    if (
      group &&
      (count === groupSize || group.length + value.length + 2 > 2_000)
    ) {
      groups.push(group);
      group = "";
      count = 0;
    }
    group += (group ? ", " : "") + value;
    count++;
  }
  if (group) groups.push(group);
  return groups;
}

export const seriesGuidance =
  "Calculate the requested numeric list once with python3 via computer_run_command. Print only its integer values separated by newlines to standard output, without indices. Respect the requested count and starting convention. Use zero as the initial Fibonacci term unless directed otherwise. Deliver the full list in chat.";
