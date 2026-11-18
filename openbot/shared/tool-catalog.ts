import { estimateTokens } from "./model-budget";

export const LOAD_TOOLS = "load_tools";
export const LOAD_TOOLS_DESCRIPTION =
  "Load the full schemas of up to six tools from the available tool directory before calling them. This only changes which schemas are sent to the model; it grants no new permission. Load a new set when switching tasks.";
export const LOAD_TOOLS_SCHEMA = {
  type: "object",
  properties: {
    names: {
      type: "array",
      items: { type: "string" },
      minItems: 1,
      maxItems: 6,
    },
  },
  required: ["names"],
  additionalProperties: false,
};

export function requestedTools(input: unknown): string[] {
  try {
    const value = typeof input === "string" ? JSON.parse(input) : input;
    return Array.isArray(value?.names)
      ? value.names
          .filter((name: unknown) => typeof name === "string")
          .slice(0, 6)
      : [];
  } catch {
    return [];
  }
}

/** Full definitions remain executable under the original grants; only their transmission is lazy. */
export function selectToolCatalog<
  T extends { name: string; description?: string },
>(tools: T[], requested: string[]) {
  if (
    !tools.some((tool) => tool.name === LOAD_TOOLS) ||
    estimateTokens(tools) <= 4_000
  )
    return { tools, directory: "" };
  // The orchestrator must be able to delegate on its first step, without a separate catalogue turn.
  const selected = new Set([
    LOAD_TOOLS,
    "run_multi_agent_workflow",
    "resume_multi_agent_workflow",
    "get_multi_agent_workflow",
    "cancel_multi_agent_workflow",
    "perform_workflow_action",
    ...requested,
  ]);
  return {
    tools: tools.filter((tool) => selected.has(tool.name)),
    directory:
      "Tool directory (names are not callable until loaded). Use load_tools with the exact names needed; their full schemas and instructions arrive on the next step. All original grants and approval checks still apply. For A2UI, load get_ui_schema and render_a2ui first.\n" +
      tools
        .filter((tool) => !selected.has(tool.name))
        .map((tool) =>
          requested.length
            ? tool.name
            : `${tool.name}: ${(tool.description ?? "").replace(/\s+/g, " ").slice(0, 60)}`,
        )
        .join("\n"),
  };
}
