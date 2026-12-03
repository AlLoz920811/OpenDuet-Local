import type { CreativeMedia, MediaAsset } from "@openbot/shared/creative-media";
import type { TranscriptItem } from "./tool-activity";

// An acknowledgement may name the subject and put the delivery notice in a second paragraph.
// Keep replies that also contain instructions, links or a separate deliverable.
const submission = /^(?:ya\s+)?(?:(?:envie|mande|he enviado|he mandado)\s+a\s+generar\b|(?:se esta generando|estoy generando|(?:empece|comence|he empezado) a generar)\s+(?:la|una|tu)\b|(?:inicie|he iniciado|solicite)\s+la generacion\b)/iu;
const deliveryNotice = /^(?:(?:la|lo|las|los) veras|podras verl[ao]s?|(?:la imagen |el resultado )?(?:aparecera|se mostrara))\s+(?:aqui\s+|en (?:este|el) chat\s+)?(?:en cuanto|cuando|una vez que)\s+(?:esten? list[ao]s?|termine(?: la generacion)?)$/iu;

function isImageAcknowledgement(text: string) {
  const sentences = text.trim().normalize("NFD").replace(/\p{M}/gu, "")
    .replace(/^(?:listo|perfecto|de acuerdo)[,.!\s]+/iu, "")
    .split(/[.!?]+(?:\s+|$)|\n+/u)
    .map(sentence => sentence.trim())
    .filter(Boolean);
  const [first, ...rest] = sentences;
  if (!first || /https?:\/\/|```|\]\(/iu.test(text)) return false;
  return (submission.test(first) || deliveryNotice.test(first)) && rest.every(sentence => deliveryNotice.test(sentence));
}
export function imageAcknowledgements(items: readonly TranscriptItem[], cards: ReadonlyMap<string, CreativeMedia>) {
  const replies = new Map<string, {call: string; assets: MediaAsset[]}[]>();
  let images: {call: string; assets: MediaAsset[]}[] = [];
  for (const item of items) {
    if (item.kind === "attachments" || (item.kind === "text" && item.role === "user")) images = [];
    if (item.kind === "tool") {
      const media = cards.get(item.toolCall.id);
      if (media?.kind === "image") images.push({call: item.toolCall.id, assets: media.assets});
    }
    if (images.length && item.kind === "text" && item.role === "assistant" && isImageAcknowledgement(item.text))
      replies.set(item.id, [...images]);
  }
  return replies;
}

export function imageDeliveryText(states: readonly (MediaAsset | undefined)[]) {
  if (!states.length) return;
  if (states.some(s => s?.failed)) return "No pude completar la generación de todas las imágenes solicitadas.";
  if (states.every(s => s?.url)) return states.length === 1
    ? "Terminé de generar la imagen"
    : "Terminé de generar las imágenes";
}

export function linkGeneratedImages(text: string) {
  const images = /!\[Imagen generada\]\((\/api\/attachments\/[a-f\d-]{36})\)/gi;
  const links = new Set(Array.from(
    text.replace(images, "").matchAll(/\[[^\]]+\]\((\/api\/attachments\/[a-f\d-]{36})\)/gi),
    match => match[1],
  ));
  // The media widget renders the preview. Reuse any link already in the reply.
  return text.replace(images, (_, url: string) => {
    if (links.has(url)) return "";
    links.add(url);
    return "[Abrir imagen original](" + url + ")";
  }).replace(/\n{3,}/g, "\n\n").trim();
}
