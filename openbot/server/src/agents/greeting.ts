/** Compare the entire utterance. Anything beyond a salutation and courtesy stays with the agent. */
export function conversationalGreeting(content: unknown): { reply: string; title: string } | undefined {
  const text = Array.isArray(content) && content.length === 1 && content[0]?.type === "text"
    ? content[0].text : content;
  if (typeof text !== "string" || !text || text.length > 120) return;

  const words = text.normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[¡!¿?,.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\bopen duet\b/g, "openduet")
    .replace(/^openduet | openduet$/g, "");

  const salutation = /^(?:hola|buen dia|buenos dias|buenas(?: tardes| noches)?)(?: openduet)?(?: |$)/.exec(words);
  const courtesy = salutation ? words.slice(salutation[0].length) : words;
  if (/^(?:como (?:estas|estais|estan|esta usted|te va|les va)|que tal|todo bien)$/.test(courtesy))
    return { reply: "¡Hola! Todo bien por aquí. ¿En qué te ayudo?", title: "Saludo inicial" };
  if (salutation && !courtesy) return { reply: "¡Hola! ¿En qué te ayudo?", title: "Saludo inicial" };
  if (/^(?:hello|hi|hey|good morning|good afternoon|good evening)$/.test(words))
    return { reply: "Hi! How can I help?", title: "Opening greeting" };
}
