export type MessageRevision = { id: string; text: string };

const prefix = /^edit:[^:]+:(.+)$/;

export function revisionRoot(id: string) {
  return prefix.exec(id)?.[1];
}

export function revisedMessageId(previous: string, next: string) {
  return `edit:${next}:${revisionRoot(previous) ?? previous}`;
}

export function revisionContent(original: string, revised: string) {
  const quote = original.trim().replace(/\s+/g, " ");
  const excerpt = quote.length > 120 ? quote.slice(0, 119) + "…" : quote;
  return `Reformulo mi mensaje «${excerpt}» con esta nueva versión:\n\n${revised}`;
}

export function displayedMessage(id: string, content: string) {
  return revisionRoot(id) ? content.replace(/^Reformulo mi mensaje «[^\n]*» con esta nueva versión:\n\n/, "") : content;
}
