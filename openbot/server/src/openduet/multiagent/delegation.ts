import type { HeadlessTool } from "@openbot/toolkit/headless-tools";
import { refFromToolName, toolNameFor } from "../../plugins/plugin-store/model";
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
  "computer_tabs",
]);
export const delegationGuidance = [
  "Answer conversational questions directly from the chat.",
  "For delegated work, list indispensable operations in requiredTools using callable names or plugin/operation references. Checks may validate a JSON object, an observed ID from a tool receipt, or an exact file path. Put every semantic requirement in acceptance.",
  "A not_delegated receipt ends this assignment. Explain the missing access and wait for the person before changing a required role or tool. Do not submit a weaker plan.",
  "Use visual for interactive websites and screen evidence, with computer_navigate, computer_read, computer_snapshot or computer_screenshot as needed. Use researcher with googleSearch for a sanitized independent public question with public sources. Split research from browser interaction when both are needed.",
  "Use operator for bounded shell, files and granted Google Cloud operations, developer for implementation and tests, architect for designs and read-only code inspection, productivity for granted Office, mail, calendar and routines, and memory for extraction from supplied material.",
  "To verify the linked GitHub App or read its granted private repositories, delegate to developer with requiredTools [github_list_private_repositories]. Use count-only output for an access check.",
  "For the software development team, use testing for dedicated test design and execution and software_qa for an independent review of coverage and execution evidence. For a combined request, make software_qa depend on testing. Use computer_run_command for requested test execution and requiredTools: [] for QA review. A failed assertion can still be a valid Testing deliverable when observed and reported accurately.",
  "For a software assignment that explicitly uses Archify or Impeccable, use architect or visual respectively, with software_read_skill in requiredTools.",
  "Counting open browser tabs requires computer_tabs on visual. A window count never proves a tab count. Check the live grant before admitting the task.",
  "The orchestrator owns delegation and final synthesis. The evaluator independently checks results.",
].join(" ");

function requestsBrowserTabCount(text: string) {
  const s = text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  if (!/\b(?:pestanas?|tabs?)\b/.test(s) || /\b(?:excel|hoja de calculo|spreadsheet|libro de trabajo)\b/.test(s)) return false;
  return /\b(?:cuantas?|cantidad|numero|conteo|cuenta|contar|count|how many|number of)\b[^.!?;]{0,70}\b(?:pestanas?|tabs?)\b|\b(?:pestanas?|tabs?)\b[^.!?;]{0,45}\b(?:count|cuantas|cuenta)\b/.test(s)
    && !/\b(?:no|sin|evita|never|without)\s+(?:contar|cuentes|count|counting)\b/.test(s);
}
export function readOnlyModelAdvice(task: Pick<Task, "role" | "objective" | "acceptance">, request = "") {
  if (task.role !== "modelador") return false;
  const text = [task.objective, ...task.acceptance, request].join(" ").toLowerCase();
  return /(?:primitiva|primitive)/.test(text) && /(?:conector|connector|blender.local.{0,3}status)/.test(text)
    && /(?:solo lectura|sólo lectura|read.only|no (?:crees|crear)|sin (?:crear|modificar))/.test(text);
}

function callableName(name: string) {
  if (["create_scene","animate_roll","render_animation","verify_animation"].includes(name))
    return toolNameFor("blender-local/"+name);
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
  // Some planners put the operation in the assignment but omit the optional tool list.
  const motionTool = task.role === "modelador" ? "create_scene" : task.role === "animador" ? "animate_roll" :
    task.role === "tecnico_render" ? "render_animation" : undefined;
  if (!required.size && motionTool && new RegExp("\\b"+motionTool+"\\b").test(task.objective) &&
      !/\b(?:no|sin|never|without|avoid)\b[^.!?;\n]{0,48}(?:create_scene|animate_roll|render_animation)\b/i.test(task.objective)) {
    required.add(callableName(motionTool));
  }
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
  const request = personRequest.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const namesGuion = /\b(?:asigna(?:le)?|delega(?:le)?|encomienda(?:le)?)\s+(?:esta tarea\s+)?a(?:l)?\s+(?:agente\s+)?guion(?:ista)?\b/.test(request);
  if (usePersonIntent && namesGuion &&
      /\b(?:computer_snapshot|inspeccion\w*|examin\w*)\b/.test(request) && /\b(?:navegador|pagina|computer_snapshot)\b/.test(request)) {
    required.add("computer_snapshot");
    role = "guionista";
  }
  if ([...required].some(tool => tool === callableName("render_animation") || tool === callableName("verify_animation")) &&
      [...required].every(tool => tool.startsWith("mcp__blender-local__") && /__(?:render_animation|verify_animation|inspect_scene|status)$/.test(tool))) role = "tecnico_render";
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
    ? { ...task }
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
  const countTabs = requestsBrowserTabCount(personRequest);
  if (countTabs) {
    const candidate = tasks.find(task => task.role === "visual" &&
      (tasks.length === 1 || requestsBrowserTabCount([task.objective, ...task.acceptance].join(" "))))
      ?? (tasks.length === 1 && tasks[0].role === "operator" ? tasks[0] : undefined);
    if (!candidate) throw new WorkflowUnavailable("El conteo de pestañas requiere una tarea visual con acceso al inventario de pestañas.");
    candidate.role = "visual";
    candidate.requiredTools = [...new Set([...(candidate.requiredTools ?? []), "computer_tabs"])];
  }
  for (const task of tasks) {
    if (readOnlyModelAdvice(task, personRequest))
      task.requiredTools = [...new Set([...(task.requiredTools ?? []), callableName("blender-local/status")])];
  }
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
  return `Task "${task.id}" cannot run as ${task.role}: required tools unavailable: ${missing.join(", ")}. Preserve the required tools and role. Report the blocker before proposing an alternative.`;
}

export class MissingDelegationTools extends WorkflowUnavailable {
  constructor(readonly task: Task, readonly missingTools: string[], readonly ambiguousTools: string[] = []) {
    super(capabilityError(task, missingTools));
  }
}

// Resolve once against this specialist's live grants. Persist the callable name so a
// later change of grants cannot silently redirect the work or its evidence checks.
function bindGrantedToolNames(task: Task, tools: readonly HeadlessTool[]): Task {
  const visible = new Set(tools.filter(tool => !tool.hidden).map(tool => tool.definition.name));
  const exactNames = new Set(tools.map(tool => tool.definition.name));
  const byOperation = new Map<string, string | null>();
  for (const name of visible) {
    const ref = refFromToolName(name);
    if (!ref) continue;
    const operation = ref.slice(ref.indexOf("/") + 1);
    byOperation.set(operation, byOperation.has(operation) ? null : name);
  }
  const ambiguous = new Set<string>();
  function resolve(requested: string) {
    const name = callableName(requested);
    if (exactNames.has(name) || /^(?:mcp__|host_|computer_)/.test(name) || name === search) return name;
    const match = byOperation.get(name);
    if (match === null) ambiguous.add(requested);
    return match ?? name;
  }
  const requiredTools = [...new Set(task.requiredTools?.map(resolve))];
  const missing = requiredTools.filter(name => !visible.has(name));
  if (missing.length) throw new MissingDelegationTools(task, missing, [...ambiguous]);
  const checks = task.checks?.map(check => check.kind === "observed_id"
    ? { ...check, tool: resolve(check.tool) } : check);
  return { ...task, requiredTools, ...(checks && { checks }) };
}

export async function checkDelegationCapabilities(
  plan: Plan,
  catalog: (task: TaskState) => Promise<HeadlessTool[]>,
  publicSearchConfigured: boolean,
): Promise<Plan> {
  const tasks = await Promise.all(
    plan.tasks.map(async (task) => {
      if (!task.requiredTools?.length) return task;
      if (task.role === "researcher") {
        const missing = task.requiredTools.filter(name => name !== search || !publicSearchConfigured);
        if (missing.length) throw new MissingDelegationTools(task, missing);
        return task;
      }
      const initial: TaskState = { ...task, attempt: 0, status: "pending" };
      return bindGrantedToolNames(task, await catalog(initial));
    }),
  );
  return { ...plan, tasks };
}
