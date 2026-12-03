const workflowControlTools = new Set([
  "run_multi_agent_workflow",
  "research_public_question",
  "resume_multi_agent_workflow",
  "get_multi_agent_workflow",
  "cancel_multi_agent_workflow",
  "perform_workflow_action",
  "review_pending_research_claims",
]);

export function isWorkflowControlTool(name: string): boolean {
  return workflowControlTools.has(name);
}

const workflowLabel = String.raw`(?:(?:id|identificador|c[oó]digo)\s+(?:(?:del|de)\s+)?)?(?:flujo(?:\s+de\s+trabajo)?|workflow)(?:\s+id)?`;
const footer = new RegExp(
  String.raw`^[ \t]*(?:[-+*][ \t]+)?(?:\*\*|__)?${workflowLabel}(?:\*\*|__)?[ \t]*[:–—-][ \t]*(?:\*\*|__)?[ \t]*`,
  "iu",
);
const uuid = String.raw`[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}`;
const fullValue = new RegExp(
  String.raw`^[\x60«“]?${uuid}[\x60»”]?(?:\*\*|__)?[. \t]*$`,
  "i",
);
const inlineId = new RegExp(
  String.raw`(?:[ \t]*[;,·–—][ \t]*|[ \t]+|^)${workflowLabel}(?:\*\*|__)?[ \t]*:?[ \t]*(?:\*\*|__)?[\x60«“]?${uuid}[\x60»”]?(?:\*\*|__)?`,
  "giu",
);

/** Keep workflow metadata available to the runtime and out of the displayed chat. */
export function withoutWorkflowReferences(text: string, streaming = false) {
  const lines = text.split(/\r?\n/);
  return lines
    .filter((line, index) => {
      const prefix = footer.exec(line)?.[0];
      if (!prefix) return true;
      const value = line.slice(prefix.length);
      if (fullValue.test(value)) return false;
      return !(
        streaming &&
        index === lines.length - 1 &&
        /^[\x60«“]?(?:[0-9a-f]+-)*[0-9a-f]*$/i.test(value)
      );
    })
    .map((line) => line.replace(inlineId, ""))
    .join("\n")
    .trimEnd();
}
