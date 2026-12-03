/** A local caption for the board. The original message stays in the conversation. */
function conciseClause(text: string) {
  if (text.length <= 140) return text;
  const parts = text.split(/[,;:]\s+|\s+(?:y luego|para que|de manera que|con el fin de que)\s+/iu);
  if (parts[0] && parts[0].length >= 24 && parts[0].length <= 140) return parts[0];
  const words = text.split(/\s+/u);
  let caption = "";
  for (const word of words) {
    if (caption && (caption.length + word.length + 1) > 140) break;
    caption += (caption ? " " : "") + word;
  }
  return caption.replace(/\s+(?:(?:y|o|de|del|para|en|con|el|la|los|las|un|una|que|a)\s*)+$/iu,"");
}
export function taskCaption(prompt: string, fallback = "Archivos adjuntos") {
  const request = (prompt.trim() || fallback).replace(/\s+/g, " ")
    .replace(/^(?:[¿¡]\s*|por favor[,\s]+|(?:me\s+)?(?:puedes|podr[ií]as)\s+|(?:quiero|necesito)\s+que\s+|(?:ay[uú]dame|ayudarme)\s+a\s+)+/iu, "");
  const clause = conciseClause(request.split(/(?:[.!?;]\s+(?=\p{Lu})|\s+y\s+(?:despu[eé]s|luego)\s+)/u)[0]!
    .replace(/[?!.;,]+$/u, "").trim());
  if (/^cu[aá]ntos a[ñn]os tienes\b|^qu[eé] edad tienes\b/iu.test(clause)) return "Pregunta sobre mi edad";
  const patterns: [RegExp, string][] = [
    [/^(?:aplica(?:r)?|ha[cz](?:er)?|realiza(?:r)?)\s+(?:(?:estos|los|unos|algunos|los siguientes)\s+)?cambios\b/iu,"Solicitud de cambios"],
    [/^(?:crea(?:r)?|genera(?:r)?|prepara(?:r)?|dise[ñn]a(?:r)?)\s+(un[ao]?|el|la|los|las)\s+/iu,"Creación de $1 "],
    [/^(?:corrige|corregir|arregla(?:r)?)\s+(el|los|la|las)\s+/iu,"Corrección de $1 "],
    [/^(?:revisa(?:r)?|verifica(?:r)?|comprueba|comprobar)\s+(el|los|la|las)\s+/iu,"Revisión de $1 "],
    [/^(?:analiza(?:r)?)\s+(el|los|la|las)\s+/iu,"Análisis de $1 "],
    [/^(?:busca(?:r)?|investiga(?:r)?)\s+/iu,"Investigación sobre "],
  ];
  for (const [match, replacement] of patterns)
    if (match.test(clause)) return clause.replace(match, replacement).replace(/\bde el\b/iu,"del");
  return clause ? clause[0]!.toLocaleUpperCase("es") + clause.slice(1) : fallback;
}
