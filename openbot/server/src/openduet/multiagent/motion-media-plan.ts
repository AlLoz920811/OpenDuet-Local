import {
  creativeMediaRequest, creativeMediaTool, creativeRoles,
  type CreativeKind, type CreativeMediaRequest,
} from "../../plugins/creative-media-models";
import type { Plan } from "./contracts";
import { creativeImageOrder } from "./creative-image-order";

const readable = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
export function boundCreativeRequest(order: CreativeMediaRequest, personText: string): CreativeMediaRequest {
  const text = readable(personText);
  const amount = /\b(?:hasta|maximo(?: de)?|presupuesto de|no mas de|up to)\s*(?:usd\s*)?\$?\s*(\d+(?:[.,]\d{1,4})?)\s*(?:usd|dolares|dollars)\b/.exec(text)
    ?? /\b(?:hasta|maximo|up to)\s*usd\s*\$?\s*(\d+(?:[.,]\d{1,4})?)\b/.exec(text);
  const cap = amount ? Number(amount[1]!.replace(",", ".")) : Infinity;
  const quoteOnly = order.quoteOnly || cap === 0 ||
    /\b(?:no (?:generes?|crees?|envies?|gastes?)|sin (?:gastar|generar|crear)|espera (?:mi|la) (?:aprobacion|autorizacion)|pide(?:me)? (?:mi )?aprobacion|cotiza(?:me)?(?: primero)?|cotizacion|quote only|do not (?:generate|create|spend)|wait for (?:my )?approval)\b/.test(text) ||
    /\b(?:hasta|maximo(?: de)?|presupuesto de|cuesta(?:n)?|autoriza(?:do)?|autorizo)\s*\$?\s*\d+(?:[.,]\d+)?\s*creditos\b/.test(text);
  const maxUsd = Math.min(cap || Infinity, order.maxUsd ?? Infinity);
  return { ...order, quoteOnly: !!quoteOnly, maxUsd: Number.isFinite(maxUsd) ? maxUsd : undefined };
}

/** Recognizes only explicit, single, text-only orders. Structured plans handle reference-based work. */
export function motionMediaPlan(text: string, hasImage: boolean): Plan | undefined {
  const source = readable(text).trim();
  if (hasImage || !text.trim() || text.length > 4000 || /\?|https?:\/\/|\b(?:avatar|luego|despues|posteriormente|blender|reel|siete tomas|cortometraje|instrucciones|prompt|pasos|proyecto|app|higgsfield|wavespeed|elevenlabs|kling|minimax|seedance|seedream|nano banana|gpt image)\b/.test(source)) return;
  const match = /^(?:(?:por favor|ahora|quiero que|puedes|podrias)\s+)*(?:genera(?:me)?|crea(?:me)?|haz(?:me)?|produce|cotiza(?:me)?)\s+(?:(?:un[ao]?|el|la|solo|sola|unico|unica|breve)\s+)*(video|clip|animacion|audio|efecto de sonido)\b/.exec(source);
  if (!match || /\b(?:del anterior|de la imagen|de la foto|esa imagen|la imagen|lo anterior|del video|imagen adjunta|mismo formato|otro video|varios|videos|referencia|con el audio|locucion|sincroniza)\b/.test(source)) return;
  const kind: CreativeKind = ["video", "clip", "animacion"].includes(match[1]!) ? "video" : "audio";
  const duration = /\b(\d+|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|quince|veinte|treinta)\s*(?:s\b|segundos?\b)/.exec(source);
  if (!duration && /\b(?:segundos|minutos|minuto|horas|hora)\b/.test(source)) return;
  const numbers: Record<string, number> = { tres:3, cuatro:4, cinco:5, seis:6, siete:7, ocho:8, nueve:9, diez:10, quince:15, veinte:20, treinta:30 };
  const seconds = duration && (numbers[duration[1]!] ?? Number(duration[1]));
  const ratio = /\b(16:9|9:16|1:1|4:3|3:4)\b/.exec(source)?.[1] ??
    (/\bvertical\b/.test(source) ? "9:16" : /\bcuadrad[oa]\b/.test(source) ? "1:1" : undefined);
  const request = creativeMediaRequest.safeParse({
    kind, prompt: text, ...(seconds ? { seconds } : {}), ratio,
    resolution: /\b(480p|720p|1080p|4k)\b/.exec(source)?.[1],
    sound: /\bcon (?:audio|sonido|musica)\b/.test(source) ? true : undefined,
  }).data;
  if (!request) return;
  return { objective: text, tasks: [{
    id: "creative_media", role: creativeRoles[kind], objective: text, dependsOn: [],
    requiredTools: [creativeMediaTool], creativeMedia: boundCreativeRequest(request, text),
    acceptance: ["Entrega el medio solicitado o la cotización cuando corresponda. Conserva las condiciones del encargo."],
  }] };
}

export function legacyImagePackage(text: string, portrait: boolean, original?: string): CreativeMediaRequest {
  const order = creativeImageOrder(text, portrait);
  return boundCreativeRequest({
    kind: "image", prompt: order.prompt, ratio: order.aspect_ratio,
    resolution: order.resolution, detailed: order.quality === "high" || order.thinking === "HIGH",
  }, original ?? text);
}

