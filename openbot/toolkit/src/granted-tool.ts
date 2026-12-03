import { z } from "zod";
import type { AuditInitiator } from "./initiator";

/** A tool a Bot holds, as the built-in runtime is handed it and executes it on the server. */
export type GrantedTool = {
  name: string;
  description: string;
  parameters: z.ZodType;
  execute: (args: unknown, execution?: { toolCallId?: string }) => Promise<string>;
  initiator?: AuditInitiator;
  /**
   * `<serverId>/<toolName>`, carried alongside the name the model is offered.
   *
   * The two spellings exist because a model tool name may not contain a slash, and selection has to
   * compare a tool against what a skill declared, which is written in the ref spelling because that
   * is how a grant is written. Carried rather than derived at the comparison, so there is one place
   * the two forms are converted (`toolNameFor`) and no second parser to drift from it.
   */
  ref: string;
};

const zonedDateTimePattern = z.toJSONSchema(
  z.iso.datetime({ offset: true }),
).pattern;
const schemaMaps = new Set([
  "$defs",
  "definitions",
  "properties",
  "patternProperties",
  "dependentSchemas",
]);
const childSchemas = new Set([
  "items",
  "prefixItems",
  "additionalItems",
  "contains",
  "additionalProperties",
  "propertyNames",
  "anyOf",
  "oneOf",
  "allOf",
  "not",
  "if",
  "then",
  "else",
]);

/** Zod's JSON Schema reader treats date-time as UTC-only; the format also permits offsets. */
function withZonedDateTimes(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withZonedDateTimes);
  if (!value || typeof value !== "object") return value;
  const schema = { ...(value as Record<string, unknown>) };
  for (const [key, child] of Object.entries(schema)) {
    if (schemaMaps.has(key) && child && typeof child === "object")
      schema[key] = Object.fromEntries(
        Object.entries(child).map(([name, entry]) => [
          name,
          withZonedDateTimes(entry),
        ]),
      );
    else if (childSchemas.has(key)) schema[key] = withZonedDateTimes(child);
  }
  if (
    schema.format === "date-time" &&
    (schema.type === "string" ||
      (Array.isArray(schema.type) && schema.type.includes("string")))
  ) {
    delete schema.format;
    if (schema.pattern === undefined || schema.pattern === zonedDateTimePattern)
      schema.pattern = zonedDateTimePattern;
    // Keep a vendor's stricter pattern and every other constraint as well as the date-time check.
    else
      schema.allOf = [
        ...(Array.isArray(schema.allOf) ? schema.allOf : []),
        { type: schema.type, pattern: zonedDateTimePattern },
      ];
  }
  return schema;
}

/**
 * A vendor's JSON Schema as something the model can be handed.
 *
 * Anything that is not an object schema describes something other than a tool's arguments, and a
 * schema we cannot read must not stop the tool being offered: an open object lets the model call it
 * and lets the vendor be the one to reject a bad argument, which is where that error belongs.
 */
export function parametersFor(inputSchema: Record<string, unknown>): z.ZodType {
  try {
    const converted = z.fromJSONSchema(
      withZonedDateTimes(inputSchema) as never,
    );
    if (converted instanceof z.ZodObject) return converted;
  } catch {}
  return z.object({}).catchall(z.unknown());
}
