import { expect, test } from "bun:test";
import { parametersFor } from "@openbot/toolkit/granted-tool";
import { z } from "zod";
import { responseToolSchema } from "../src/openduet/multiagent/runners";
import { BLENDER_TOOLS, blenderSchemas } from "../src/plugins/blender-local";

function inspect(
  value: unknown,
  visit: (node: Record<string, unknown>) => void,
) {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) inspect(item, visit);
    return;
  }
  visit(value as Record<string, unknown>);
  for (const item of Object.values(value)) inspect(item, visit);
}

test("real Blender grant roundtrip produces Responses-compatible schemas with runtime validation retained", () => {
  for (const tool of BLENDER_TOOLS) {
    // This is the exact registry -> granted tool -> multiagent provider path.
    const granted = parametersFor(tool.inputSchema);
    const roundtrip = z.toJSONSchema(granted);
    const normalized = responseToolSchema(roundtrip);
    inspect(normalized, (node) => {
      expect(node).not.toHaveProperty("allOf");
      expect(node).not.toHaveProperty("prefixItems");
      expect(node).not.toHaveProperty("default");
    });
    expect(roundtrip).toEqual(z.toJSONSchema(granted)); // No original mutation.
    if (tool.name === "inspect_scene" || tool.name === "render_preview") {
      const sceneId = (
        normalized.properties as Record<string, Record<string, unknown>>
      ).sceneId!;
      expect(sceneId.pattern).toBeString();
      expect(
        new RegExp(String(sceneId.pattern)).test("../../outside.blend"),
      ).toBe(false);
      expect(
        granted.safeParse({ sceneId: "../../outside.blend" }).success,
      ).toBe(false);
      expect(
        granted.safeParse({ sceneId: "12345678-1234-4234-8234-123456789abc" })
          .success,
      ).toBe(true);
    }
    if (tool.name === "create_scene") {
      const properties = normalized.properties as Record<string, unknown>;
      const camera = properties.camera as {
        properties: { location: Record<string, unknown> };
      };
      expect(camera.properties.location.minItems).toBe(3);
      expect(camera.properties.location.maxItems).toBe(3);
      expect(camera.properties.location.items).toEqual({
        type: "number",
        minimum: -100,
        maximum: 100,
      });
    }
  }
  const id = "12345678-1234-4234-8234-123456789abc";
  expect(blenderSchemas.render_preview.parse({ sceneId: id }).frame).toBe(1);
  expect(
    blenderSchemas.inspect_scene.safeParse({ sceneId: "not-a-uuid" }).success,
  ).toBe(false);
});

test("schema normalization retains conflicting constraints and fields named default", () => {
  const conflicting = {
    type: "string",
    allOf: [{ pattern: "^a" }, { pattern: "z$" }],
  };
  expect(responseToolSchema(conflicting).allOf).toEqual(conflicting.allOf);
  const schema = responseToolSchema({
    type: "object",
    properties: { default: { type: "string", default: "server value" } },
    required: ["default"],
  });
  expect(schema.properties).toEqual({ default: { type: "string" } });
  expect(schema.required).toEqual(["default"]);
});
