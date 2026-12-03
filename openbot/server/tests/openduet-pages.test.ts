import { describe, expect, test } from "bun:test";
import { previewOf } from "../src/openduet/pages";

describe("a card's preview", () => {
  const chart = {
    type: "bars" as const,
    items: [
      { label: "Mon", value: 12 },
      { label: "Tue", value: 18 },
      { label: "Wed", value: 24 },
    ],
  };
  test("a deck whose chart is on slide 3 previews slide 3's bars", () => {
    expect(
      previewOf({
        slides: [
          { title: "Cover", blocks: [{ type: "text", text: "This week." }] },
          {
            title: "Highlights",
            blocks: [{ type: "bullets", items: ["Weekends grew"] }],
          },
          { title: "Orders by day", blocks: [chart] },
          { title: "Next week", blocks: [chart] },
        ],
      }),
    ).toEqual({ title: "Orders by day", blocks: [chart] });
  });

  test("a deck with no chart previews its first slide, and a page its first four blocks", () => {
    expect(
      previewOf({
        slides: [
          { title: "Cover", blocks: [] },
          { title: "Second", blocks: [] },
        ],
      }),
    ).toEqual({ title: "Cover", blocks: [] });
    expect(previewOf({ slides: [] })).toEqual({ blocks: [] });
    const text = (n: number) => ({ type: "text" as const, text: `Line ${n}` });
    expect(
      previewOf({ blocks: [1, 2, 3, 4, 5].map(text) }).blocks,
    ).toHaveLength(4);
  });
});
