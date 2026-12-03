import type { SlideLayoutVersion } from "@openbot/shared/slide-fit";
export type { PageKind } from "@openbot/shared/page-look";

/** Blocks persisted by the former page creator and displayed in saved pages. */
export type PageBlock =
  | { type: "heading"; text: string }
  | { type: "text"; text: string }
  | { type: "bullets"; items: string[] }
  | { type: "metrics"; items: { label: string; value: string; note?: string }[] }
  | { type: "bars"; label?: string; scale?: number; highlight?: number; items: { label: string; value: number }[] }
  | { type: "list"; title?: string; items: { text: string; note?: string }[] }
  | { type: "timeline"; items: { date: string; title: string; text?: string }[] }
  | { type: "decision"; question: string; options: { title: string; pros: string[]; cons: string[] }[]; pick?: string }
  | { type: "checklist"; items: { id: string; text: string; checked: boolean }[] }
  | { type: "table"; columns: string[]; rows: string[][] }
  | { type: "comparison"; columns: { title: string; items: string[] }[] }
  | { type: "image"; alt: string; svg: string };

export type PageSlide = { title: string; blocks: PageBlock[] };

export type PageContent =
  | { blocks: PageBlock[] }
  | { slides: PageSlide[]; layoutVersion?: SlideLayoutVersion };

/** Remove continuation marks from the saved slide's preview title. */
export function ownTitle(title: string): string {
  return title.replace(/(?: \(continued\))+$/, "");
}
