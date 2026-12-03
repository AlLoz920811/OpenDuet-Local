import { expect, test } from "bun:test";
import { LEAST_SCALE, SLIDE_WIDTH } from "@openbot/shared/slide-fit";

test("phone captions never scale below their authored size at 320px", () => {
  expect(SLIDE_WIDTH).toBeLessThanOrEqual(264);
  expect(LEAST_SCALE).toBe(1);
});
