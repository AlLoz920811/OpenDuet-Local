import { expect, test } from "bun:test";
import { z } from "zod";
import { parametersFor } from "../src/granted-tool";

test("date-time round trips retain timezone offsets and reject invalid dates", () => {
  const source = z.toJSONSchema(
    z.strictObject({ departureTime: z.iso.datetime({ offset: true }) }),
  );
  const parameters = parametersFor(source);
  for (const departureTime of [
    "2026-11-12T08:00:00-06:00",
    "2026-11-12T20:00:00+06:00",
    "2026-11-12T14:00:00Z",
  ]) {
    expect(parameters.parse({ departureTime })).toEqual({ departureTime });
  }
  for (const departureTime of [
    "2026-11-12T08:00:00",
    "2026-02-30T08:00:00-06:00",
    "2026-11-12T25:00:00+06:00",
    "tomorrow",
  ]) {
    expect(parameters.safeParse({ departureTime }).success).toBe(false);
  }
  expect(parameters.safeParse({}).success).toBe(false);
  expect(
    parameters.safeParse({ departureTime: "2026-11-12T14:00:00Z", extra: true })
      .success,
  ).toBe(false);
});

test("nested referenced date-times accept offsets while explicit constraints survive", () => {
  const source = {
    type: "object",
    properties: {
      visits: { type: "array", items: { $ref: "#/$defs/visit" } },
      utcOnly: { type: "string", format: "date-time", pattern: "Z$" },
      shortTime: { type: "string", format: "date-time", maxLength: 20 },
      nullableTime: {
        type: ["string", "null"],
        format: "date-time",
        pattern: "Z$",
      },
    },
    $defs: {
      visit: {
        type: "object",
        properties: { at: { type: "string", format: "date-time" } },
        required: ["at"],
      },
    },
  };
  const before = structuredClone(source);
  const parameters = parametersFor(source);
  const offset = "2026-11-12T08:00:00-06:00";
  expect(parameters.parse({ visits: [{ at: offset }] })).toEqual({
    visits: [{ at: offset }],
  });
  expect(parameters.safeParse({ visits: [{ at: "2026-11-12" }] }).success).toBe(
    false,
  );
  expect(parameters.safeParse({ utcOnly: offset }).success).toBe(false);
  expect(
    parameters.safeParse({ utcOnly: "2026-11-12T14:00:00Z" }).success,
  ).toBe(true);
  expect(parameters.safeParse({ shortTime: offset }).success).toBe(false);
  expect(parameters.safeParse({ nullableTime: null }).success).toBe(true);
  expect(parameters.safeParse({ nullableTime: offset }).success).toBe(false);
  expect(source).toEqual(before);
});

test("schema normalization leaves literal defaults and other string formats intact", () => {
  const literal = { type: "string", format: "date-time" };
  const parameters = parametersFor({
    type: "object",
    properties: {
      configuration: { type: "object", default: literal },
      day: { type: "string", format: "date" },
    },
  });
  expect(parameters.parse({})).toEqual({ configuration: literal });
  expect(parameters.safeParse({ day: "2026-02-30" }).success).toBe(false);
  expect(parameters.safeParse({ day: "2026-11-12" }).success).toBe(true);
});
