import type { RunAgentInput } from "@ag-ui/client";
import { researchRoleOfTool } from "@openbot/shared/research";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { z } from "zod";
import { readTaskBrief } from "@openbot/shared/task-brief";
import { renderRequest } from "../openduet/multiagent/render-request";
import { latestUserText } from "../plugins/selection";
import { workflowCalendar } from "../openduet/multiagent/calendar";
import { CALENDAR_CREATE_MEET } from "../plugins/google-calendar-write";

// A scoped turn can only narrow existing grants. Unknown, ordinary operational requests continue
// through normal skill selection. Tool names in a model message or a frontend hint are never grants.
const sources = {
  publicWeb:
    /\b(?:internet|web|fuentes? publicas?|public sources?|google search)\b|https?:\/\//,
  gmail: /\bgmail\b/,
  outlook: /\boutlook\b/,
  onedrive: /\bonedrive\b/,
  teams: /\bteams\b/,
  calendar: /\b(?:calend[ae]r(?:io)?|agenda)\b/,
  meet: /\b(?:google meet|(?:en|por|de|con) meet)\b/,
  sheets: /\b(?:google sheets|hoja de google|sheets)\b/,
  docs: /\b(?:google docs|documento de google)\b/,
  slides: /\b(?:google slides|presentacion de google)\b/,
  excel: /\bexcel\b/,
  drive: /\b(?:google )?drive\b/,
  routines: /\b(?:rutina[s]?|routine[s]?)\b/,
};
type Source = keyof typeof sources;
export type ConversationScope = ReadonlySet<Source>;
const externalVerb =
  /\b(?:abre|abrir|open|busca[r]?|search|find|visita[r]?|visit|navega[r]?|browse|consulta[r]?|lee[r]?|read|revisa[r]?|check|list[ae]?|muestra(?:me)?|show|crea[r]?|create|escribe|write|edit[ae]?|actualiza[r]?|update|guarda[r]?|save|publica[r]?|publish|envia[r]?|send|insert[ae]?|programa[r]?|schedule|investiga[r]?|research|compara[r]?|compare|usa[r]?|use)\b/;
const synthetic =
  /\b(?:fictici[oa]s?|hipotetic[oa]s?|simulad[oa]s?|datos sinteticos|fictional|hypothetical|synthetic (?:data|example)|made[- ]up)\b/;
const chatSource =
  /\b(?:solo|solamente|unicamente|exclusivamente|only)\b[^.!?\n]{0,60}\b(?:chat|conversacion|conversation|transcript)\b|\b(?:aqui en el chat|here in (?:the )?chat)\b/;
const noTools =
  /\b(?:sin (?:usar|consultar|acceder a|utilizar)?\s*(?:cuentas ni )?(?:las |mis |tus )?herramientas|(?:do not|don't|without|no) (?:use|using|external)?\s*(?:external )?tools)\b/;
const noAccounts =
  /\b(?:sin (?:abrir|acceder a|consultar|usar)|without (?:opening|accessing|using)) (?:mis |my |any )?(?:cuentas|accounts)\b/;
const negated =
  /\b(?:sin|without|no (?:uses?|usar|consultes|consultar|abras|abrir|envies|enviar|accedas|acceder)|do not|don't|never)\b/;
const math =
  /\d[\d.,]*\s*(?:[+*/÷×%-]|de|of|entre|out of)\s*\d|\b(?:porcentaje|por ciento|promedio|mediana|percentage|average|median)\b/;
const followup =
  /\b(?:anterior(?:es)?|esos?|esas?|ese|esa|mismo|misma|entonces|those|these|previous|that (?:result|value|function)|el resultado|los datos del chat)\b/;
const operation =
  /\b(?:terminal|repositorio|repository|git|carpeta|folder|archivo|file|adjunto|attachment|correo|email|inbox|buzon|mi calendario|my calendar|evento|event|reservar|genera un video|navegador|browser)\b/;

function normalized(value: string) {
  return value
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/«[^»]*»|“[^”]*”|"[^"]*"|`[^`]*`/gs, " ");
}

function requestedSources(text: string): Set<Source> {
  const allowed = new Set<Source>();
  // Separate denials from a later affirmative action, e.g. "sin abrir Outlook, crea una hoja en Sheets".
  for (const clause of text.split(
    /[,;.!?\n]|\b(?:pero|but|y luego|and then)\b/,
  )) {
    const positive = clause.split(negated, 1)[0];
    if (
      !externalVerb.test(positive) ||
      /\b(?:ejemplo de|imagina|imagine|pretend|simula|supongamos|redacta|draft|escribe (?:un |el )?(?:asunto|correo|borrador|ejemplo)|write (?:an? |the )?(?:email|draft|example))\b/.test(
        positive,
      )
    )
      continue;
    for (const key of Object.keys(sources) as Source[])
      if (sources[key].test(positive)) allowed.add(key);
  }
  return allowed;
}

function excludedSources(text: string): Set<Source> {
  const excluded = new Set<Source>();
  for (const clause of text.split(
    /[,;.!?\n]|\b(?:pero|but|y luego|and then)\b/,
  )) {
    const denial = negated.exec(clause);
    if (!denial) continue;
    for (const key of Object.keys(sources) as Source[])
      if (sources[key].test(clause.slice(denial.index))) excluded.add(key);
  }
  return excluded;
}

/** null preserves the ordinary authorized tools path; an empty set is a text-only turn. */
export function conversationScope(
  input: RunAgentInput,
): ConversationScope | null {
  let exercise = false;
  let direct = false;
  let scope: ConversationScope | null = null;
  for (const message of input.messages) {
    if (message.role !== "user") continue;
    const raw = latestUserText([message]);
    const ask = readTaskBrief(raw) ?? raw;
    const text = normalized(ask);
    const renderOperation = renderRequest(ask);
    const requested = requestedSources(text);
    const excluded = excludedSources(text);
    for (const denied of excluded) requested.delete(denied);
    if (!text) {
      exercise = direct = false;
      scope = null;
      continue;
    }
    if (
      /\b(?:cambio de tema|otro tema|fin del ejercicio|new topic|end (?:the|this) exercise)\b/.test(
        text,
      )
    )
      exercise = false;
    const explicit =
      chatSource.test(text) ||
      noTools.test(text) ||
      noAccounts.test(text) ||
      excluded.size > 0;
    const newOperation = !!renderOperation ||
      /\b(?:abre|abrir|open|edita|guarda|save|crea|create|ejecuta|run|programa|schedule)\b[^.;!?\n]{0,65}\b(?:repositorio|repository|carpeta|folder|archivo|file|terminal|tarea|task|video)\b/.test(
        text,
      );
    exercise =
      synthetic.test(text) || (chatSource.test(text) && !requested.size) ||
      (exercise && !(newOperation && !explicit && !requested.size));
    if (explicit || exercise) {
      if (noAccounts.test(text))
        for (const source of requested)
          if (source !== "publicWeb") requested.delete(source);
      scope = noTools.test(text) ? new Set() : requested;
    } else if (
      !requested.size &&
      !renderOperation &&
      !operation.test(text) &&
      !(/\b(?:delega|encarga|crea|genera|renderiza|produce)\b/.test(text) &&
        /\b(?:cortometraje|animacion|render|blender|3d|mp4)\b/.test(text)) &&
      ((math.test(text) && /\d/.test(text)) || (direct && followup.test(text)) ||
        /^(?:[¿¡]?\s*(?:hola|gracias|hello|thanks|que fecha es hoy|que dia es hoy|what day is it|what is today's date))[?! .]*$/.test(text) ||
        ((/^(?:traduce|translate|resume|summarize|reescribe|rewrite)\b/.test(text) ||
          /^(?:redacta\b[^:]+\bcon (?:esta informacion|estos datos|este texto)|draft\b[^:]+\busing (?:this information|the following))\s*:/.test(text)) &&
          /[:«“"]/.test(latestUserText([message]))))
    ) {
      scope = new Set();
    } else {
      scope = null;
    }
    direct = scope?.size === 0;
  }
  return scope;
}

export function scopedTools(
  tools: GrantedTool[],
  scope: ConversationScope,
): GrantedTool[] {
  return tools.filter(({ ref }) => {
    const [vendor, name] = ref.split("/");
    if (scope.has("publicWeb") && researchRoleOfTool(vendor, name)) return true;
    if (vendor === "google-workspace")
      return (
        (scope.has("calendar") && name.startsWith("calendar_") && name !== CALENDAR_CREATE_MEET) ||
        (scope.has("meet") && [CALENDAR_CREATE_MEET, "calendar_get_event", "calendar_list_events"].includes(name)) ||
        (scope.has("gmail") && name.startsWith("gmail_"))
      );
    if (vendor === "google-drive") {
      return (
        scope.has("drive") ||
        (scope.has("docs") && name.endsWith("_document")) ||
        (scope.has("slides") && name.endsWith("_presentation")) ||
        (scope.has("sheets") &&
          (name.endsWith("_spreadsheet") || name.endsWith("_sheet_range")))
      );
    }
    return (
      (scope.has("outlook") &&
        ["microsoft-outlook", "microsoft-outlook-personal"].includes(vendor)) ||
      (scope.has("onedrive") && vendor === "microsoft-onedrive") ||
      (scope.has("teams") && vendor === "microsoft-teams") ||
      (scope.has("excel") && vendor === "excel-live") ||
      (scope.has("routines") && vendor === "routines")
    );
  });
}

// The researcher only needs the public question. No model-supplied DAG, previous messages or
// private/tool outputs can become arguments to a public workflow through this capability.
export function publicQuestion(input: RunAgentInput): string | undefined {
  const current = latestUserText(input.messages);
  for (const clause of current.split(/[,;\n]|[.!?](?=\s|$)|\b(?:pero|but|y luego|and then)\b/i)) {
    const clean = clause.trim();
    const text = normalized(clean);
    if (!/^(?:por favor\s+|please\s+)?(?:busca[r]?|investiga[r]?|research|search|find|consulta[r]?|compara[r]?|compare)\b/.test(text)) continue;
    if (!sources.publicWeb.test(text) || negated.test(text)) continue;
    if (Object.entries(sources).some(([source, pattern]) => source !== "publicWeb" && pattern.test(text))) continue;
    return clean.length <= 4000 ? clean : undefined;
  }
  return undefined;
}

export function publicResearchTool(workflow: GrantedTool, question: string): GrantedTool {
  return {
    ...workflow,
    name: "research_public_question",
    description: "Research the public question provided in this turn with the independent researcher and Google Search.",
    parameters: z.strictObject({}),
    execute: async (_args, execution) => workflow.execute({
      objective: question,
      tasks: [{ id: "research", role: "researcher", objective: question,
        acceptance: ["Answer the public question using verifiable public sources."],
        dependsOn: [], requiredTools: ["googleSearch"] }],
    }, execution),
  };
}

export function scopedInput(
  input: RunAgentInput,
  granted: ReadonlySet<string>,
): RunAgentInput {
  const calls = new Set<string>();
  const messages: RunAgentInput["messages"] = [];
  for (const message of input.messages) {
    if (message.id === "openbot:personal-memory") continue;
    if (message.role === "assistant" && message.toolCalls?.length) {
      const toolCalls = message.toolCalls.filter((call) =>
        granted.has(call.function.name),
      );
      for (const call of toolCalls) calls.add(call.id);
      if (message.content || toolCalls.length)
        messages.push({ ...message, toolCalls });
    } else if (message.role !== "tool" || calls.has(message.toolCallId)) {
      messages.push(message);
    }
  }
  return {
    ...input,
    // Frontend callbacks bypass the server-tool registry. They must not reintroduce capabilities
    // excluded by the current turn. The user's actual attachments and channel instructions remain.
    tools: [],
    context: input.context.filter(
      (entry) =>
        entry.description !== "OpenBot personal memory" &&
        !entry.description.startsWith("A2UI Component Schema") &&
        !entry.description.startsWith("A2UI render tool usage guide"),
    ),
    messages,
  };
}

export function withChatCalendar(
  input: RunAgentInput,
  now = new Date(),
  timeZone?: string,
): RunAgentInput {
  const clock = workflowCalendar(now.toISOString(), timeZone);
  const description = "OpenDuet turn calendar";
  return {
    ...input,
    context: [
      ...input.context.filter((entry) => entry.description !== description),
      {
        description,
        value: `Local date: ${clock.localDate}. Time zone: ${clock.timeZone}. Instant: ${clock.instant}. Resolve relative dates in this zone unless the user specifies another.`,
      },
    ],
  };
}
