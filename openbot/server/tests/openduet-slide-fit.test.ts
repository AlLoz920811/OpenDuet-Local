import { describe, expect, test } from "bun:test";
import { linesOf, ROW_LABEL_WIDTH, rowLabelWidth, SLIDE_FIT_HEIGHT, slideHeight, widthOf } from "@openbot/shared/slide-fit";

describe("the fit check's measure", () => {
  test("a title alone is one line, and a slide is at most as tall as it is wide", () => {
    expect(slideHeight({ title: "Orders", blocks: [] })).toBe(22);
    expect(SLIDE_FIT_HEIGHT).toBeLessThanOrEqual(298);
  });

  test("lines break after a hyphen, dash, question mark or ellipsis, as Chrome breaks them, and not after a slash", () => {
    // Measured in Chrome at 90px: "aaaa-" | "bbbbbbbbbb" | "bbbbbb", and "x/12345678" | "90123456".
    expect(linesOf("aaaa-bbbbbbbbbbbbbbbb", 15, "regular", 90)).toBe(3);
    expect(linesOf("aaaa—bbbbbbbbbbbbbbbb", 15, "regular", 90)).toBe(3);
    expect(linesOf("x/1234567890123456", 15, "regular", 90)).toBe(2);
    expect(linesOf("double-wall boxes", 15, "regular", 1000)).toBe(1);
  });

  test("a row label's column widens to its longest word, so an address stays whole", () => {
    const bars = {
      type: "bars" as const,
      items: [
        { label: "noreply@shopify.com", value: 12 },
        { label: "Ana", value: 3 },
      ],
    };
    const width = rowLabelWidth(bars);
    expect(width).toBeGreaterThan(ROW_LABEL_WIDTH);
    expect(widthOf("noreply@shopify.com", 13, "regular")).toBeLessThanOrEqual(
      width,
    );
    expect(
      rowLabelWidth({ ...bars, items: [{ label: "Mon", value: 1 }] }),
    ).toBe(ROW_LABEL_WIDTH);
  });

  test("Latin Extended, Greek and Cyrillic count at an em or more, so a word in them never reads short", () => {
    for (let code = 0x0100; code <= 0x052f; code++) {
      if (code >= 0x0300 && code <= 0x036f) continue;
      expect(
        widthOf(String.fromCodePoint(code), 13, "regular"),
      ).toBeGreaterThanOrEqual(13);
    }
    expect(widthOf("é", 13, "regular")).toBeLessThan(13);
  });

  test("more words make a taller slide, never a shorter one", () => {
    const short = slideHeight({
      title: "Orders",
      blocks: [{ type: "text", text: "Weekends grew." }],
    });
    const long = slideHeight({
      title: "Orders",
      blocks: [{ type: "text", text: "Weekends grew. ".repeat(12) }],
    });
    expect(long).toBeGreaterThan(short);
  });
});
