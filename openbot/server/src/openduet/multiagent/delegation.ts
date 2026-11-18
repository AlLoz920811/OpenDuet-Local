import type { HeadlessTool } from "@openbot/toolkit/headless-tools";
import { toolNameFor } from "../../plugins/plugin-store/model";
import {
  type Plan,
  planSchema,
  type Task,
  type TaskState,
  WorkflowUnavailable,
} from "./contracts";
import { receiptObject } from "./receipt";

// Provider-native research has no MCP registration. The researcher is its only caller.
const search = "googleSearch";
const navigate = "computer_navigate";
const browserTools = new Set([
  navigate,
  "computer_read",
  "computer_snapshot",
  "computer_screenshot",
  "computer_click",
  "computer_type",
  "computer_key",
  "computer_scroll",
]);
export const delegationGuidance = [
  "Answer conversational questions directly from the chat.",
  "For delegated work, list indispensable operations in requiredTools using callable names or plugin/operation references. Checks may validate a JSON object, an observed ID from a tool receipt, or an exact file path. Put every semantic requirement in acceptance.",
  "Use visual for interactive websites and screen evidence, with computer_navigate, computer_read, computer_snapshot or computer_screenshot as needed. Use researcher with googleSearch for a sanitized independent public question with public sources. Split research from browser interaction when both are needed.",
  "Use operator for bounded shell, files and granted Google Cloud operations, developer for implementation and tests, architect for designs and read-only code inspection, productivity for granted Office, mail, calendar and routines, and memory for extraction from supplied material.",
  "The orchestrator owns delegation and final synthesis. The evaluator independently checks results.",
].join(" ");

function callableName(name: string) {
  if (name.startsWith("host-access/"))
    return `host_${name.slice("host-access/".length)}`;
  return name.includes("/") ? toolNameFor(name) : name;
}

function explicitWebIntent(
  text: string,
): typeof navigate | typeof search | undefined {
  const normalized = text
    .trim()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase();
  const action = normalized.replace(
    /^(?:(?:please|ahora|ayudame a|puedes|can you)\s+|por favor[, ]+)+/,
    "",
  );
  if (
    /^(?:navigate|browse|visit|open|naveg(?:a|ar|ue)|visita(?:r)?|abr[ei](?:r)?|(?:usa(?:r)?|use) (?:el |the )?(?:navegador|browser|computer_navigate))\b/.test(
      action,
    ) &&
    /https?:\/\/|\b(?:sitio|pagina|portal|web|website|page|site|browser|navegador|computer_navigate)\b/.test(
      action,
    )
  )
    return navigate;
  if (
    /^(?:research|investiga(?:r)?|busca(?:r)?|compara(?:r)?|contrasta(?:r)?|search|compare|find|fact-check)\b/.test(
      action,
    ) &&
    /\b(?:public sources|public web|on the (?:web|internet)|across the web|fuentes publicas|en (?:la web|internet)|google search)\b/.test(
      action,
    )
  )
    return search;
  return undefined;
}

function routeTask(
  task: Task,
  personRequest: string,
  usePersonIntent: boolean,
): Task {
  const required = new Set((task.requiredTools ?? []).map(callableName));
  for (const check of task.checks ?? []) {
    if (check.kind === "file_exists") required.add("computer_read_file");
    if (check.kind === "observed_id") {
      if ([search, "read_observation", "load_tools"].includes(check.tool))
        throw new WorkflowUnavailable(
          "An observed ID check needs a domain operation that returns a structured receipt.",
        );
      required.add(check.tool);
    }
  }
  let role = task.role;
  if (role === "operator" || role === "visual" || role === "researcher") {
    // Structured requirements are language-independent. Older callers also describe
    // the operation in their objective or acceptance criteria. Never read tool output.
    const userIntent = explicitWebIntent(personRequest);
    const intent =
      (usePersonIntent && userIntent) || explicitWebIntent(task.objective);
    if (intent) required.add(intent);
    const namesNavigate = task.acceptance.some(
      (criterion) =>
        /\bcomputer_navigate\b/.test(criterion) &&
        !/\b(?:no|sin|not|without|never|avoid|evita)\b/i.test(
          criterion.split("computer_navigate")[0],
        ),
    );
    if (namesNavigate) required.add(navigate);
    const browser = [...required].some((tool) => browserTools.has(tool));
    if (browser && required.has(search))
      throw new WorkflowUnavailable(
        "Separate interactive browsing (visual) and independent public research (researcher) into different tasks.",
      );
    if (browser) role = "visual";
    else if (required.has(search)) {
      // Do not silently transmit a differently scoped assignment to a public search
      // provider. The person can request public research, or the planner can submit
      // an explicitly public, independent task with a sanitized objective.
      if (role !== "researcher" && userIntent !== search)
        throw new WorkflowUnavailable(
          "Public search requires an independent researcher task. Submit only the public question and public acceptance criteria.",
        );
      role = "researcher";
    }
    if (role === "researcher") required.add(search);
  }
  return role === task.role && !required.size
    ? task
    : {
        ...task,
        role,
        requiredTools: [...required],
      };
}

export function routeDelegation(plan: Plan, personRequest: string): Plan {
  const tasks = plan.tasks.map((task) =>
    routeTask(task, personRequest, plan.tasks.length === 1),
  );
  const intent = explicitWebIntent(personRequest);
  if (intent && !tasks.some((task) => task.requiredTools?.includes(intent))) {
    // Older planners sometimes split "retrieve the title" from "summarize it",
    // without naming the browser in the retrieval task. Only repair an unambiguous
    // assignment. Otherwise the planner must identify the responsible specialist.
    const expected = intent === navigate ? "visual" : "researcher";
    const eligible = tasks.filter(
      (task) => task.role === expected || task.role === "operator",
    );
    const [candidate, other] = eligible;
    if (!candidate || other)
      throw new WorkflowUnavailable(
        `The person's request requires ${expected} with ${intent}. Assign that operation to a separate explicit task.`,
      );
    tasks[tasks.indexOf(candidate)] = routeTask(candidate, personRequest, true);
  }
  // Revalidate the DAG after routing: a task switched to public research cannot
  // inherit a private predecessor, even when its originally proposed role could.
  return planSchema.parse({ ...plan, tasks });
}

export function missingRequiredTools(
  task: TaskState,
  tools: readonly HeadlessTool[],
): string[] {
  const missing = new Set(task.requiredTools ?? []);
  if (!missing.size) return [];
  for (const tool of tools)
    if (!tool.hidden) missing.delete(tool.definition.name);
  // Already completed calls in this task's authoritative journal are reusable
  // evidence. A revoked grant still prevents any new execution through its gateway.
  for (const call of task.checkpoint?.calls ?? []) {
    if (!missing.size) break;
    if (missing.has(call.name) && receiptObject(call, { allowTruncated: true }))
      missing.delete(call.name);
  }
  return [...missing];
}

export function capabilityError(task: Task, missing: string[]) {
  return `Task "${task.id}" cannot run as ${task.role}: required tools unavailable: ${missing.join(", ")}. Choose a role with those tools or split the task. Grants and approval rules still apply.`;
}

export async function checkDelegationCapabilities(
  plan: Plan,
  catalog: (task: TaskState) => Promise<HeadlessTool[]>,
  publicSearchConfigured: boolean,
): Promise<void> {
  await Promise.all(
    plan.tasks.map(async (task) => {
      if (!task.requiredTools?.length) return;
      const initial: TaskState = { ...task, attempt: 0, status: "pending" };
      const missing =
        task.role === "researcher"
          ? task.requiredTools.filter(
              (name) => name !== search || !publicSearchConfigured,
            )
          : missingRequiredTools(initial, await catalog(initial));
      if (missing.length)
        throw new WorkflowUnavailable(capabilityError(task, missing));
    }),
  );
}
