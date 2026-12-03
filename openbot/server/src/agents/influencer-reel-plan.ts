import { AbstractAgent, type BaseEvent, EventType, type RunAgentInput } from "@ag-ui/client";
import { MAX_FILE_LIST_PAGE } from "@openbot/shared/file-list";
import { selectedSkillSlugs } from "@openbot/shared/selected-skills";
import { readTaskBrief } from "@openbot/shared/task-brief";
import { pilotExecution } from "@openbot/shared/pilot-execution";
import { from } from "rxjs";
import { z } from "zod";

const sources = "Influencer/Reels/fuentes";
const listTool = "computer_list_files";
const readTool = "computer_read_file";
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const label = z.string().regex(/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,79}$/u);
const manifest = z.object({
  date: z.string().regex(datePattern),
  selected_mod: z.string().regex(/^MOD[1-9]\d?$/),
  status: z.literal("complete_verified"),
  reel: z.string().regex(/^Reels\/[a-z0-9_-]+\.mp4$/i),
  master_duration: z.number().positive(),
  voice: z.object({ name: label, model: label, voice_type: label.optional(), voice_selection: z.string().optional() }),
  shots: z.array(z.object({
    take: z.number().int().positive(),
    start_frame: z.number().int().nonnegative(),
    end_frame: z.number().int().positive(),
    reference: z.string().regex(/^MOD[1-9]\d?\/(?:HD\/)?frame\d+\.png$/i),
  })).length(7),
  lipsync: z.object({ model: label, quality: label, actual_video_credits: z.number().nonnegative().optional() }),
  verification: z.object({
    fps: z.number().int().positive(),
    frames: z.number().int().positive(),
    seconds: z.number().positive(),
    size: z.tuple([z.number().int().positive(), z.number().int().positive()]),
    opening_zoom: z.object({ duration_seconds: z.number().positive(), scale: z.number().gt(1) }),
  }),
});
type Manifest = z.infer<typeof manifest>;

function parseJson(value: unknown): unknown {
  if (typeof value !== "string") return;
  try { return JSON.parse(value); } catch { return undefined; }
}

export function asksForInfluencerReelPlan(text: string): boolean {
  const normalized = (readTaskBrief(text) ?? text).normalize("NFD")
    .replace(/\p{M}/gu, "").toLowerCase().trim().replace(/\s+/g, " ");
  return /^(?:(?:enlista|lista|dame|describe|explica) (?:los )?(?:pasos|proceso) para (?:crear|hacer|producir) (?:otro|un nuevo) reel|^como (?:creo|hago|produzco) (?:otro|un nuevo) reel) (?:de liza|de la influencer)(?: con (?:los )?datos especificos(?: del proyecto influencer)?)?(?:[.!?] ?(?:usa|toma) como referencia el ultimo reel terminado)?[.!?]?$/.test(normalized);
}

const contentText = (content: unknown) => typeof content === "string" ? content :
  Array.isArray(content) && content.length === 1 && content[0]?.type === "text" ? content[0].text : "";

export function influencerReelPlanAgent(identity: { agentId: string; description: string }, input: RunAgentInput) {
  if (selectedSkillSlugs(input.context).length || input.resume?.length ||
      ![listTool, readTool].every(name => input.tools.some(tool => tool.name === name))) return;
  const user = input.messages.findLast(message => message.role === "user");
  if (asksForInfluencerReelPlan(contentText(user?.content))) return new InfluencerReelPlanAgent(identity);
}

const highlights = [
  "Gancho y fecha. Mirada frontal.",
  "Primera noticia y dato principal.",
  "Qué cambia con la primera noticia.",
  "Segunda noticia y cifra verificable.",
  "Tercera noticia y su relevancia.",
  "Cuarta noticia.",
  "Pregunta de cierre y sonrisa suave.",
];

function render(m: Manifest, path: string) {
  const { fps, seconds, frames, size, opening_zoom: zoom } = m.verification;
  const pad = (n: number) => String(n).padStart(2, "0");
  const timecode = (n: number) => pad(Math.floor(n / fps / 60)) + ":" + pad(Math.floor(n / fps) % 60) + ":" + pad(n % fps);
  const rows = m.shots.map((shot, i) =>
    "| " + shot.take + " | " + timecode(shot.start_frame) + "–" + timecode(shot.end_frame) +
    " | `" + shot.reference + "` | " + highlights[i] + " |").join("\n");
  const percent = new Intl.NumberFormat("es-MX", { maximumFractionDigits: 1 }).format((zoom.scale - 1) * 100);
  const voiceModel = m.voice.model === "elevenlabs_v4" ? "Eleven v4" : m.voice.model;
  const voice = m.voice.voice_type === "preset" ? "preset " + m.voice.name : m.voice.name;
  const provider = /\bhiggsfield\b/i.test(m.voice.voice_selection ?? "") ? " de Higgsfield" : "";
  const cost = m.lipsync.actual_video_credits == null ? "" : " Las tomas de referencia consumieron **" +
    m.lipsync.actual_video_credits + " créditos de video**.";
  return [
    "El último reel verificado en el registro de Influencer es el del **" + m.date + "**. Usa **" + m.selected_mod + "** y sus referencias para repetir ese estilo.",
    "1. **Selecciona las noticias.** Define la fecha de cobertura en hora de Ciudad de México. Elige hasta cuatro noticias de IA y guarda por cada una titular, enlace a la fuente primaria, fecha, dato comprobable y por qué importa.",
    "2. **Escribe el guion.** Usa estas siete tomas como guía. Los tiempos del reel anterior están en minutos, segundos y fotogramas.",
    "| Toma | Tiempo | Frame de referencia | Contenido |\n|---|---|---|---|\n" + rows,
    "3. **Graba la locución.** Usa el " + voice + provider + " con **" + voiceModel + "**. Guarda un WAV continuo de **" + m.master_duration + " s** y coloca los cortes en las pausas reales de la nueva narración.",
    "4. **Cotiza y anima.** Usa **" + m.lipsync.model + " " + m.lipsync.quality + "** con el frame y el fragmento de audio de cada toma." + cost +
      " Obtén una cotización nueva para los siete clips antes de enviarlos.",
    "5. **Monta y verifica.** Aplica en edición un zoom suave del **" + percent + " % en los primeros " + zoom.duration_seconds +
      " s**, centrado en el rostro. Une las tomas con el WAV continuo y exporta **MP4 vertical " + size.join(" × ") +
      ", " + fps + " fps, " + frames + " fotogramas y " + seconds + " s**. Reproduce el video completo y revisa sincronía labial, encuadre, zoom y duración.",
    "6. **Guarda la entrega.** Pon el MP4 en `Influencer/Reels/` y conserva el audio, las tomas y el registro de producción en `Influencer/Reels/fuentes/<fecha>/`.",
    "Referencias en el workspace\n\n- `" + path + "`\n- `Influencer/" + m.reel + "`",
  ].join("\n\n");
}

class InfluencerReelPlanAgent extends AbstractAgent {
  run({ messages, threadId, runId }: RunAgentInput) {
    const history = messages.slice(messages.findLastIndex(message => message.role === "user") + 1);
    const calls = history.flatMap(message => message.role === "assistant" ? message.toolCalls ?? [] : []);
    const events: BaseEvent[] = [{ type: EventType.RUN_STARTED, threadId, runId }];
    const end = () => from([...events, { type: EventType.RUN_FINISHED, threadId, runId }] satisfies BaseEvent[]);
    function request(name: string, args: Record<string, unknown>) {
      const key = JSON.stringify(args);
      const call = calls.find(call => call.function.name === name && call.function.arguments === key);
      if (!call) {
        const toolCallId = crypto.randomUUID();
        events.push({ type: EventType.TOOL_CALL_START, toolCallId, toolCallName: name },
          { type: EventType.TOOL_CALL_ARGS, toolCallId, delta: key },
          { type: EventType.TOOL_CALL_END, toolCallId });
        return;
      }
      const result = history.find(message => message.role === "tool" && message.toolCallId === call.id);
      return z.record(z.string(), z.unknown()).safeParse(parseJson(result?.role === "tool" ? result.content : undefined)).data ?? {};
    }
    function reply(text: string, verified: boolean) {
      pilotExecution.getStore()?.recordWorkflowResult?.(verified ? "completed" : "failed", text);
      const messageId = crypto.randomUUID();
      events.push({ type: EventType.TEXT_MESSAGE_START, messageId, role: "assistant" },
        { type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta: text },
        { type: EventType.TEXT_MESSAGE_END, messageId });
      return end();
    }
    const unavailable = () => reply("No encontré un registro completo y verificable del último reel de Influencer en el workspace.", false);
    const dates = new Set<string>();
    let cursor: string | undefined;
    const seen = new Set<string>();
    do {
      const list = request(listTool, { path: sources, limit: MAX_FILE_LIST_PAGE, ...(cursor ? { cursor } : {}) });
      if (!list) return end();
      if (list.ok !== true || !Array.isArray(list.entries)) return unavailable();
      for (const entry of list.entries) {
        if (entry?.kind !== "folder" || typeof entry.path !== "string" || !entry.path.startsWith(sources + "/")) continue;
        const date = entry.path.slice(sources.length + 1);
        if (datePattern.test(date)) dates.add(date);
      }
      cursor = typeof list.nextCursor === "string" ? list.nextCursor : undefined;
      if (list.truncated === true && !cursor) return unavailable();
      if (cursor && (seen.has(cursor) || seen.size >= 9)) return unavailable();
      if (cursor) seen.add(cursor);
    } while (cursor);
    for (const date of [...dates].sort().reverse().slice(0, 6)) {
      const path = sources + "/" + date + "/produccion.json";
      const read = request(readTool, { path });
      if (!read) return end();
      if (read.ok !== true || read.truncated === true) continue;
      const parsed = manifest.safeParse(parseJson(read.text));
      if (!parsed.success || parsed.data.date !== date) continue;
      const m = parsed.data;
      const v = m.verification;
      if (v.frames !== v.fps * v.seconds || m.master_duration !== v.seconds ||
          m.shots.some((s, i) => s.take !== i + 1 || s.start_frame !== (m.shots[i - 1]?.end_frame ?? 0) ||
            s.end_frame <= s.start_frame || !s.reference.startsWith(m.selected_mod + "/")) ||
          m.shots.at(-1)?.end_frame !== v.frames) continue;
      return reply(render(m, path), true);
    }
    return unavailable();
  }
}
