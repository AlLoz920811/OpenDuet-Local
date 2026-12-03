import { estimateTokens } from "./model-budget";

/** Measure a Unicode-safe prefix with the same estimator used at admission. */
export function contextExcerpt(
  text: string | readonly string[],
  tokens: number,
  offset = 0,
  limit = Infinity,
) {
  const chars = typeof text === "string" ? Array.from(text) : text;
  let lo = Math.min(offset, chars.length);
  let hi = Math.min(chars.length, lo + limit, lo + Math.max(0, tokens) * 3);
  while (lo < hi) {
    const middle = Math.ceil((lo + hi) / 2);
    if (estimateTokens(chars.slice(offset, middle).join("")) <= tokens)
      lo = middle;
    else hi = middle - 1;
  }
  return {
    text: chars.slice(offset, lo).join(""),
    totalCharacters: chars.length,
    nextOffset: lo < chars.length ? lo : null,
  };
}
