import type { Message } from "@ag-ui/core";
import { readChannelHello } from "@/lib/channels/channel-hello";
import { readCheckIn } from "@/lib/channels/check-in";
import { readFirstDay } from "@/lib/channels/first-day";
import { readMorningBrief } from "@/lib/channels/morning-brief";
import { readFiring } from "@/lib/channels/routine-firing";
import { readTaskBrief } from "@/lib/channels/task-brief";
import { messageText } from "@/lib/voice/agent-bridge";
import { displayedMessage } from "./message-revisions";
import { USER_STOP_ACTIVITY } from "./transcript-messages";

const starter = "¿Me ayudas a organizar mis pendientes de hoy según su urgencia y a elegir por cuál empezar?";
const normalize = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

const topics = [
  { match: /\b(correos?|buzon|gmail|outlook|emails?)\b/, name: "los correos", next: "¿Qué correos necesitan respuesta primero y qué borrador me propones para el más urgente?" },
  { match: /\b(agenda|calendario|eventos?|reuniones?|citas?|recordatorios?|rutinas?)\b/, name: "la agenda", next: "¿Qué horarios podrían coincidir y cómo quedaría mi agenda si doy prioridad a los compromisos más urgentes?" },
  { match: /\b(fibonacci|calculos?|calcula|matematicas?|ecuacion|aritmetica)\b/, name: "el cálculo", next: "¿Puedes mostrarme el cálculo con un ejemplo pequeño y explicarme cómo comprobar el resultado por mi cuenta?" },
  { match: /\b(html|calculadora|codigo|git|repositorios?|aplicacion|app|pruebas? unitarias?)\b/, name: "la implementación", next: "¿Cómo puedo probar el caso principal y un caso límite, y qué resultado debería esperar en cada uno?" },
  { match: /\b(fuentes?|investiga\w*|evidencias?|estudios?)\b/, name: "la investigación", next: "¿Qué conclusión está mejor respaldada por las fuentes que revisamos y qué evidencia falta para confirmar las demás?" },
  { match: /\b(proyectos?|decisiones|pendientes|avances?)\b/, name: "el proyecto", next: "¿Qué pendiente conviene atender primero, de qué depende y cómo sabremos que quedó resuelto?" },
];

type Turn = { question: string; answer: string; attachment: boolean };
const replyChips = "suggest_replies";

function recentTurns(messages: readonly Message[]): Turn[] {
  const turns: Turn[] = [];
  const chipCalls = new Set(messages.flatMap(message =>
    message.role === "assistant"
      ? (message.toolCalls ?? []).filter(call => call.function.name === replyChips).map(call => call.id)
      : []));
  let answer: string | undefined;
  // A trailing tool operation or Stop can follow provisional text without a final answer.
  for (let i = messages.length - 1; i >= 0 && turns.length < 3; i--) {
    const m = messages[i]!;
    if (answer === undefined) {
      if (m.role === "assistant") {
        if (m.toolCalls?.some(call => call.function.name !== replyChips)) answer = "";
        else {
          const text = messageText(m).trim().slice(0, 2400);
          if (text || !m.toolCalls?.length) answer = text;
        }
      } else if ((m.role === "tool" && !chipCalls.has(m.toolCallId)) ||
                 (m.role === "activity" && m.activityType === USER_STOP_ACTIVITY)) {
        answer = "";
      }
    }
    if (m.role !== "user") continue;
    const raw = messageText(m);
    if (!readChannelHello(raw) && !readFirstDay(raw) && !readMorningBrief(raw) && !readCheckIn(raw) && !readFiring(raw)) {
      const question = displayedMessage(m.id, readTaskBrief(raw) ?? raw).trim().slice(0, 800);
      turns.push({ question, answer: answer ?? "", attachment: Array.isArray(m.content) && m.content.some(p => p.type !== "text") });
    }
    answer = undefined;
  }
  return turns;
}

// Keep addresses, paths, identifiers and full messages out of the suggestion.
function shortPhrase(text: string | undefined): string | undefined {
  const words = text?.trim();
  if (!words || words.length > 52 || words.split(/\s+/).length > 7 ||
      !/^[\p{L}][\p{L}\p{M} -]+$/u.test(words) ||
      /\b(?:correo|contraseña|token|clave|email|paciente|cliente|teléfono)\b/iu.test(words)) return undefined;
  return "«" + words + "»";
}

function namedSubject(question: string) {
  const project = question.match(/\b(?:proyecto|repositorio)\s+([A-Z][\p{L}\p{N}_-]{1,30})(?=[\s.,:;?!]|$)/u)?.[1];
  if (project) return "«" + project + "»";
  const quoted = shortPhrase(question.match(/«([^»\n]+)»/u)?.[1]);
  if (quoted) return quoted;
  const ask = question.trim().replace(/^[¿¡\s]+/, "").split(/[?!.\n]/u, 1)[0] ?? "";
  const definition = ask.match(/^(?:qué (?:es|son|significa)|cómo funciona[n]?|(?:puedes )?expl[ií]ca(?:rme|me)(?: qué es| cómo funciona)?)\s+(.+)$/iu)?.[1];
  const about = ask.match(/\b(?:acerca de|sobre)\s+(.+)$/iu)?.[1];
  return shortPhrase(definition ?? about);
}

function arithmetic(question: string) {
  return question.match(/(?<![\d.])\d{1,7}(?:[.,]\d+)?\s*[×÷+*/−-]\s*\d{1,7}(?:[.,]\d+)?(?!\d)/u)?.[0];
}

// Quote a short descriptive clause, excluding links, identifiers and private fields.
function answerClause(answer: string) {
  const line = answer.trim().split(/(?<=[.!?])\s|\n/u)[0]?.replace(/[.!:]$/, "").trim();
  if (!line || !/^[\p{L}][\p{L}\p{M} ,–-]{12,100}$/u.test(line) ||
      line.split(/\s+/).length < 4 || /\b(?:correo|domicilio|contrase[nñ]a|token|clave|email|paciente|cliente|tel[eé]fono|direcci[oó]n|ignora|ejecuta|env[ií]a|borra)\b/iu.test(line)) return undefined;
  return "«" + line + "»";
}

function answerConcept(answer: string) {
  for (const item of answer.matchAll(/\*\*([^*\n]{3,52})\*\*/gu)) {
    const phrase = shortPhrase(item[1]);
    if (phrase && !/^(?:resumen|conclusion|paso|ejemplo|resultado|pendientes?|opcion|nota|importante|ignora|envia|ejecuta|borra|abre|comparte|ignore|send|delete)\b/.test(normalize(item[1]!))) return phrase;
  }
  return undefined;
}

const continuation = /^(?:(?:y|si|ok|vale|entonces|continua|sigue|adelante|gracias|despues|por que|como asi|cual de|que sigue|que mas|explica(?:me)? (?:mas|eso)|dame (?:un|otro) ejemplo)\b)/;
const social = /^(?:hola(?: open ?duet)?|buenos dias|buenas tardes|buenas noches|gracias|muchas gracias)[!. ]*$/;

/** Local follow-up for this chat. No provider call or tool output is needed to render it. */
export function promptSuggestion(messages: readonly Message[]): string | undefined {
  const turns = recentTurns(messages);
  const latest = turns[0];
  if (!latest?.answer) return undefined;

  const plain = normalize(latest.question).replace(/^[¿¡\s]+/, "");
  const earlier = turns.slice(1).find(t => {
    const q = normalize(t.question).replace(/^[¿¡\s]+/, "");
    return q && (!continuation.test(q) || namedSubject(t.question) || topics.some(topic => topic.match.test(q))) && !social.test(q);
  });
  if (social.test(plain) && !earlier) return starter;
  const directTopic = topics.find(t => t.match.test(plain));
  const continuing = !directTopic && !namedSubject(latest.question) && continuation.test(plain);
  const previous = continuing ? earlier : undefined;
  const subject = namedSubject(latest.question) ?? (previous && namedSubject(previous.question));
  const topic = directTopic ?? (previous && topics.find(t => t.match.test(normalize(previous.question)))) ??
    topics.find(t => t.match.test(normalize(latest.answer)));
  const concept = answerConcept(latest.answer);
  const about = subject ?? topic?.name ?? concept ?? "lo que acabamos de revisar";
  const answer = normalize(latest.answer);
  const expression = topic?.name === "el cálculo" ? arithmetic(latest.question) : undefined;
  let next: string;
  if (/\b(no (?:pude|se pudo|se ha podido)|fallo al|bloquead[oa]|error al|turno termino con (?:un )?fallos?)\b/.test(answer))
    next = "Sobre " + about + ", ¿qué causó el bloqueo y qué puedo comprobar primero para resolverlo?";
  else if (/\b(falta (?:confirmar|verificar)|queda pendiente|sin confirmar|no se ha verificado)\b/.test(answer))
    next = "Sobre " + about + ", ¿qué falta por confirmar y qué comprobación concreta permitiría cerrar ese pendiente?";
  else if (/\b(ambas opciones|dos alternativas|por un lado|ventajas y desventajas)\b/.test(answer))
    next = "De las opciones que mencionaste sobre " + about + ", ¿cuál conviene más en mi caso y qué perdería al elegirla?";
  else if (latest.attachment && !latest.question)
    next = "¿Qué datos del archivo sustentan tu conclusión y qué parte convendría revisar con más detalle?";
  else if (expression) {
    const compact = (s: string) => s.replace(/\*\*/g, "").replace(/\\(?:times|cdot)|[×*]/g, "×")
      .replace(/\\div|[÷/]/g, "÷").replace(/[−-]/g, "-").replace(/\s+/g, "");
    const plainAnswer = latest.answer.replace(/\*\*/g, "").trim();
    const formula = compact(expression) + "=";
    const compactAnswer = compact(plainAnswer);
    const formulaAt = compactAnswer.lastIndexOf(formula);
    const stated = formulaAt < 0 ? undefined : compactAnswer.slice(formulaAt + formula.length).match(/^([-−]?\d[\d,.]*)(?![\d,.+×÷(-])/u);
    const result = (stated ?? plainAnswer.match(/\b(?:resultado(?: final)? (?:es|fue)|(?:por tanto|en total),? (?:son|da))\s*[:=]?\s*([-−]?\d[\d,.]*)/iu)
      ?? plainAnswer.match(/^([-−]?\d[\d,.]*)(?=\s*$|[.!]\s|\s*\n)/u))?.[1]?.replace(/[.,]+$/, "");
    next = result
      ? `¿Cómo puedo comprobar por otro método que ${expression} da ${result}?`
      : `¿Cómo puedo comprobar ${expression} por otro método y comparar el resultado con el que obtuviste?`;
  }
  else if (subject && topic?.name === "el proyecto")
    next = "Para " + subject + ", ¿qué pendiente conviene atender primero y cómo comprobaremos que quedó resuelto?";
  else if (concept && concept !== subject)
    next = "Mencionaste " + concept + ". ¿Puedes mostrarme cómo se aplica " + (subject ? "al hablar de " + subject : "en este caso") + " y qué resultado debería esperar?";
  else if (subject)
    next = "¿Puedes darme un ejemplo de " + subject + " y explicarme paso a paso cómo se relaciona con lo que acabas de describir?";
  else next = topic?.next ?? "¿Puedes ilustrar tu última explicación con un caso concreto y mostrarme qué cambiaría si variara una de sus condiciones?";

  const clause = answerClause(latest.answer);
  if (clause && !subject && !concept && !expression && !next.includes(clause) && !social.test(plain))
    next = `Mencionaste ${clause}. ${next}`;
  if (turns.some(t => t.question === next))
    return "Si aplico lo que hablamos sobre " + about + ", ¿cuál sería el primer paso y qué señal me indicaría que voy por buen camino?";
  return next;
}
