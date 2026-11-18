import { fromMarkdown } from "mdast-util-from-markdown";

type MarkdownNode = {
  type: string;
  position?: { start: { offset?: number }; end: { offset?: number } };
  children?: MarkdownNode[];
};

/** Accept LaTeX delimiters used by agents without rewriting examples, code or URLs. */
export function normalizeChatMath(text: string): string {
  if (!text.includes("\\(") && !text.includes("\\[")) return text;
  const protectedRanges: [number, number][] = [];
  function visit(node: MarkdownNode) {
    if (
      ["code", "inlineCode", "html", "link", "image", "definition"].includes(
        node.type,
      )
    ) {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (start !== undefined && end !== undefined)
        protectedRanges.push([start, end]);
    } else if (node.children) {
      for (const child of node.children) visit(child);
    }
  }
  visit(fromMarkdown(text));
  const convert = (value: string) =>
    value.replace(
      /(?<!\\)\\\(([\s\S]*?)(?<!\\)\\\)|(?<!\\)\\\[([\s\S]*?)(?<!\\)\\\]/g,
      (_match, inline: string | undefined, block: string | undefined) =>
        inline !== undefined
          ? `$$${inline}$$`
          : `\n\n$$\n${block?.trim()}\n$$\n\n`,
    );
  let result = "";
  let offset = 0;
  for (const [start, end] of protectedRanges) {
    result += convert(text.slice(offset, start)) + text.slice(start, end);
    offset = end;
  }
  return result + convert(text.slice(offset));
}
