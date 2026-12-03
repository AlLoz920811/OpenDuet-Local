import { createHash } from "node:crypto";
import { isMarkedUntrusted } from "../../untrusted-content";
import { matchesRecordedArguments } from "./context-cycles";
import type { ToolCall } from "./contracts";

type Json = Record<string, unknown>;
const candidates = new Set([
  "computer_list_files",
  "motion_list_skills",
  "software_list_skills",
  "mcp__higgsfield__models_explore",
]);
const metadata = [
  "description",
  "parameters",
  "medias",
  "tags",
  "capabilities",
  "aspect_ratios",
];
const financial =
  /\b(costs?|credits?|prices?|pricing|quotas?|balance|remaining|charges?|paid|unlim|unlimited|free)\b/i;
export function protectedContent(value: unknown) {
  const text = JSON.stringify(value);
  const words = text
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replaceAll("_", " ")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  return (
    financial.test(words) ||
    /\b(?:costos?|creditos?|cuotas?|precios?|tarifas?|saldo|error|refused|payment)\b/i.test(
      words,
    ) ||
    /\b(?:MXN|USD|EUR)\b|[$€£]\s*\d/i.test(words) ||
    /(?:AGENTS|SKILL)\.md|\b(?:job[_ -]?id|receipts?|approvals?|grants?|permissions?)\b|"(?:error|isError|refused|job|payment)"\s*:/i.test(
      words,
    )
  );
}
function object(value: unknown): value is Json {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function failed(value: Json) {
  return (
    value.ok === false ||
    value.isError === true ||
    value.refused === true ||
    value.truncated === true ||
    value.error != null ||
    ["failed", "error", "refused", "pending"].includes(String(value.status))
  );
}

/** Only reproducible discovery metadata is archived; financial fields and tails remain exact. */
export function projectDiscoveryResult(
  call: ToolCall,
  invocation: Json,
  output: string,
): string | undefined {
  if (
    !candidates.has(call.name) ||
    call.state !== "completed" ||
    call.result !== output ||
    output.length <= 1000 ||
    invocation.name !== call.name ||
    invocation.call_id !== call.id ||
    !matchesRecordedArguments(invocation.arguments, call)
  )
    return undefined;
  let prefix = "";
  let suffix = "";
  let body = output;
  if (isMarkedUntrusted(output)) {
    const opening = output.indexOf('\n<untrusted_data source="');
    const start = output.indexOf(">\n", opening) + 2;
    const end = output.indexOf("\n", start);
    if (opening < 0 || start < 2 || end < start) return undefined;
    prefix = output.slice(0, start);
    body = output.slice(start, end);
    suffix = output.slice(end);
  }
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (!object(value) || failed(value)) return undefined;
  let changed = false;
  if (call.name === "computer_list_files") {
    if (
      value.ok !== true ||
      value.path !== call.args.path ||
      value.truncated !== false ||
      !Array.isArray(value.entries) ||
      !value.entries.every(
        (entry) =>
          object(entry) &&
          typeof entry.path === "string" &&
          typeof entry.kind === "string" &&
          !failed(entry),
      )
    )
      return undefined;
    // Preserve entries identifying instruction documents and any financial metadata.
    const kept = value.entries.filter(
      (entry) =>
        /(?:^|[/\\])(?:AGENTS|SKILL)\.md$/i.test(String(entry.path)) ||
        protectedContent(entry),
    );
    if (kept.length < value.entries.length) {
      value.observedEntryCount = value.entries.length;
      value.entries = kept;
      changed = true;
    }
  } else if (call.name === "motion_list_skills" || call.name === "software_list_skills") {
    if (
      typeof value.role !== "string" ||
      !Array.isArray(value.skills) ||
      !Array.isArray(value.missing) ||
      !value.skills.every(
        (skill) =>
          object(skill) &&
          typeof skill.slug === "string" &&
          typeof skill.title === "string" &&
          !failed(skill),
      )
    )
      return undefined;
    for (const skill of value.skills) {
      if (
        typeof skill.summary === "string" &&
        !protectedContent(skill.summary)
      ) {
        delete skill.summary;
        changed = true;
      }
    }
  } else {
    let models: Json[];
    if (call.args.action === "get") {
      if (
        typeof call.args.model_id !== "string" ||
        value.id !== call.args.model_id ||
        typeof value.name !== "string"
      )
        return undefined;
      models = [value];
    } else if (
      ["search", "list", "recommend"].includes(String(call.args.action)) &&
      Array.isArray(value.items) &&
      value.items.every(
        (model) =>
          object(model) &&
          typeof model.id === "string" &&
          typeof model.name === "string" &&
          !failed(model),
      )
    ) {
      models = value.items;
    } else return undefined;
    for (const model of models) {
      for (const key of metadata) {
        if (model[key] !== undefined && !protectedContent(model[key])) {
          delete model[key];
          changed = true;
        }
      }
    }
  }
  if (!changed) return undefined;
  value.contextProjection = {
    kind: "saved_discovery",
    partial: true,
    tool: call.name,
    args: call.args,
    observedCharacters: Array.from(output).length,
    observedUtf8Sha256: createHash("sha256").update(output).digest("hex"),
    checkpointCallId: call.id,
    recovery: {
      tool: "read_observation",
      callId: call.id,
      field: "result",
      offset: 0,
      limit: 1000,
    },
  };
  const projected = `${prefix}${JSON.stringify(value)}${suffix}`;
  return projected.length < output.length ? projected : undefined;
}
