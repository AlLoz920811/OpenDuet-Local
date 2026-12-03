const normalized = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

const noMemory =
  /\b(?:sin (?:usar|consultar|guardar en) (?:la )?(?:memoria|herramientas)|no (?:guardes|anotes|registres|uses (?:la )?memoria)|solo (?:para )?(?:esta respuesta|este turno)|para esta respuesta|sin herramientas)\b/i;

export const memoryOptOut = (text: string) => noMemory.test(normalized(text));

const historyTerms = new Set("que cual quien cuando donde como dime puedes favor recuerdas recuerda recuerdame dijimos dije dijiste hablamos mencione mencionamos mencionaste usamos discutimos acordamos habiamos quedamos era fue estaba antes anterior anteriores hilo hilos chat memoria historial conversacion el la se un una de del en por para con sobre esta este es las los lo le me mi ya tu y".split(" "));

export function historyQueries(text: string): string[] {
  const request = normalized(text);
  if (memoryOptOut(request) || !/^(?:[¿¡\s]*)(?:(?:por favor[,]?\s+)?(?:que|cual|quien|cuando|donde|como|busca|consulta|revisa|dime|recuerdas|recuerdame|te acuerdas|en que)\b)/.test(request) ||
      !/\b(?:historial|hilos?|conversacion(?:es)?|antes|anterior(?:es)?|viejo|previo|dij(?:e|imos|iste)|hablamos|habias|habiamos|habia|mencion(?:e|amos|aste)|acordamos|acordado|quedamos|decidimos|comentamos|recuerdas|te acuerdas)\b/.test(request))
    return [];
  const quoted = [...text.matchAll(/["«“]([^"»”]{2,120})["»”]/gu)].map(match => match[1]!.trim());
  const words = [...new Set(request.match(/[\p{L}\p{N}]{3,}/gu) ?? [])]
    .filter(word => !historyTerms.has(word)).slice(0, 9);
  return [...new Set([...quoted, words.join(" "), ...words.slice(-2)].filter(Boolean))].slice(0, 4);
}
