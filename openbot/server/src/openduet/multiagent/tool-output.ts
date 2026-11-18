import { PROJECT_INSTRUCTIONS_TOOL } from "@openbot/shared/project-instructions";

export const WORKFLOW_TRUNCATION_MARKER =
  "\n[Output truncated to the workflow context budget.]";

/** Preserve complete project rules and their revision; a cut JSON tail loses the review gate. */
export function workflowToolOutput(
  name: string,
  result: unknown,
  limit = 24000,
): string {
  const content = typeof result === "string" ? result : JSON.stringify(result);
  let structured = result;
  if (typeof result === "string") {
    try {
      structured = JSON.parse(result);
    } catch {
      // Plain text has no structured project-instruction envelope.
    }
  }
  if (
    name === PROJECT_INSTRUCTIONS_TOOL ||
    name === "azure_read_skill" ||
    name === "azure_read_test_evidence" ||
    name === "azure_test_resource_group" ||
    name === "vertex_grounded_research" ||
    name === "vertex_research_revision" ||
    (structured !== null &&
      typeof structured === "object" &&
      "projectInstructions" in structured)
  )
    return content;
  return content.length > limit
    ? `${content.slice(0, limit)}${WORKFLOW_TRUNCATION_MARKER}`
    : content;
}
