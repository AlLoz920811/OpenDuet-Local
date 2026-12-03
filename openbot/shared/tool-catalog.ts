import { estimateTokens } from "./model-budget";

export const LOAD_TOOLS = "load_tools";
export const LOAD_TOOLS_DESCRIPTION =
  "Load schemas from the tool directory before calling them. List up to six names in priority order. If a schema is still absent, load it on its own. Loading changes neither permissions nor approvals.";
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
>(tools: T[], requested: string[], alwaysAvailable: readonly string[] = [], maxTokens?: number) {
  if (
    !tools.some((tool) => tool.name === LOAD_TOOLS) ||
    estimateTokens(tools) <= Math.min(4_000, maxTokens ?? 4_000)
  )
    return { tools, directory: "" };
  const selected = new Set([LOAD_TOOLS, ...alwaysAvailable]);
  if (maxTokens === undefined) {
    for (const name of ["run_multi_agent_workflow", "resume_multi_agent_workflow",
      "get_multi_agent_workflow", "cancel_multi_agent_workflow", "perform_workflow_action", ...requested])
      selected.add(name);
  } else {
    const byName = new Map(tools.map(tool => [tool.name, tool]));
    let tokens = estimateTokens(tools.filter(tool => selected.has(tool.name)));
    const priority = [...new Set(requested)].filter(name => byName.has(name));
    for (const [index, name] of priority.entries()) {
      if (selected.has(name)) continue;
      const cost = estimateTokens([byName.get(name)]);
      // A single explicitly requested schema may use the rest of the model's input allowance.
      // The model call still checks its hard context limit before sending it.
      if (tokens + cost > maxTokens && index > 0) continue;
      selected.add(name);
      tokens += cost;
    }
  }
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
