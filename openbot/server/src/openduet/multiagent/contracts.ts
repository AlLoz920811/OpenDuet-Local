import {
  EARTH_AREA_CALL,
  earthChangeMapSchema,
} from "@openbot/shared/earth-change-map";
import { z } from "zod";
import { openDuetModels } from "../model-selection";
import { isMotionRole, motionModels, motionRoles } from "./motion";
import { creativeMediaRequest, creativeMediaTool, creativeRoles } from "../../plugins/creative-media-models";
import type { MotionModelTier } from "./models";
import type { WorkContext } from "./work-context";
import type { PendingClaim } from "./pending-claims";
import type { PendingResearchReview } from "./pending-research-review";
import { isScoutRole, scoutModels, scoutRoles } from "./scout";

export const roles = [
  "architect",
  "developer",
  "testing",
  "software_qa",
  "researcher",
  "geospatial",
  "azure",
  "operator",
  "visual",
  "memory",
  "productivity",
  ...scoutRoles,
  ...motionRoles,
] as const;
export type AgentRole = (typeof roles)[number];
const softwareQualityModels = {
  testing: { model: "gemini-4-neon", effort: "high" },
  software_qa: { model: "gemini-4-neon", effort: "medium" },
} as const;
export const legacyAgentModels = {
  orchestrator: { model: openDuetModels.sol, effort: "medium" },
  architect: { model: openDuetModels.astra, effort: "high" },
  developer: { model: openDuetModels.sol, effort: "high" },
  researcher: { model: "gemini-4-argon", effort: "medium" },
  geospatial: { model: "gemini-3.8-flash", effort: "low" },
  azure: { model: openDuetModels.sol, effort: "high" },
  operator: { model: openDuetModels.sol, effort: "medium" },
  visual: { model: "gpt-6.1-terra", effort: "medium" },
  memory: { model: "gpt-6-luna", effort: "low" },
  productivity: { model: openDuetModels.sol, effort: "medium" },
  evaluator: { model: openDuetModels.sol, effort: "high" },
  ...softwareQualityModels,
  ...scoutModels,
  ...motionModels,
} as const;

export const gemini4AgentModels = {
  orchestrator: { model: "gemini-4-neon", effort: "medium" },
  architect: { model: "gemini-4-carbon", effort: "high" },
  developer: { model: "gemini-4-neon", effort: "high" },
  researcher: { model: "gemini-4-argon", effort: "medium" },
  geospatial: { model: "gemini-4-hydrogen", effort: "low" },
  azure: { model: "gemini-4-neon", effort: "high" },
  operator: { model: "gemini-4-hydrogen", effort: "medium" },
  visual: { model: "gemini-4-neon", effort: "medium" },
  memory: { model: "gemini-4-hydrogen", effort: "low" },
  productivity: { model: "gemini-4-hydrogen", effort: "medium" },
  evaluator: { model: "gemini-4-argon", effort: "medium" },
  ...softwareQualityModels,
  ...scoutModels,
  director: { model: "gemini-4-argon", effort: "high" },
  guionista: { model: "gemini-4-argon", effort: "medium" },
  artista: { model: "gemini-4-neon", effort: "medium" },
  modelador: { model: "gemini-4-neon", effort: "high" },
  tecnico_render: { model: "gemini-4-hydrogen", effort: "medium" },
  animador: { model: "gemini-4-neon", effort: "medium" },
  optimizador: { model: "gemini-4-neon", effort: "medium" },
  programador: { model: "gemini-4-neon", effort: "high" },
  disenador: { model: "gemini-4-neon", effort: "medium" },
  auditor: { model: "gemini-4-carbon", effort: "high" },
  publicador: { model: "gemini-4-hydrogen", effort: "medium" },
  auxiliar: { model: "gemini-4-hydrogen", effort: "low" },
} as const satisfies Record<keyof typeof legacyAgentModels, AgentModel>;

type AgentModel = { model: string; effort: string };
export const gemini4Enabled = process.env.OPENDUET_AGENT_STACK === "gemini4";
export const gemini4DirectChat = { model: "gemini-4-hydrogen", effort: "low" } as const;
export const agentModels: Record<keyof typeof legacyAgentModels, AgentModel> =
  gemini4Enabled ? gemini4AgentModels : {
    ...legacyAgentModels,
    ...Object.fromEntries(motionRoles.map(role => [role, gemini4AgentModels[role]])),
  };
export const isVertexModel = (model: string) =>
  /^gemini-(?:4-(?:neon|carbon|argon|hydrogen)|3\.8-flash)$/.test(model);
export const agentModelRef = (model: string) =>
  `${isVertexModel(model) ? "vertex" : "openai"}/${model}`;

export function specialistModel(task: Pick<TaskState, "role" | "checkpoint" | "objective" | "dependsOn" | "acceptance">): AgentModel {
  if (task.checkpoint?.model) return task.checkpoint.model;
  if (task.checkpoint?.steps || task.checkpoint?.calls.length)
    return legacyAgentModels[task.role];
  const config = agentModels[task.role];
  if (task.role === "programador" &&
      (task.dependsOn.length >= 2 || task.acceptance.length >= 4 || task.objective.length >= 1600))
    return { ...config, effort: "xhigh" };
  return config;
}

export function evaluationModel(task: Pick<TaskState, "role" | "checkpoint" | "objective" | "dependsOn" | "acceptance">): AgentModel {
  if (isScoutRole(task.role)) {
    const complex = task.role === "scout_verifier" || task.dependsOn.length > 1 ||
      /ambigu|contradic|conflic/i.test(task.objective);
    return { model: complex ? "gpt-6.2-astra" : "gpt-6.2-sol", effort: "high" };
  }
  const standard = isMotionRole(task.role) ? gemini4AgentModels.evaluator : agentModels.evaluator;
  if (!gemini4Enabled && !isMotionRole(task.role)) return standard;
  const writer = specialistModel(task).model;
  const difficult = task.acceptance.length >= 4 || task.dependsOn.length >= 2 ||
    task.role === "architect" || task.role === "auditor";
  if (writer === "gemini-4-argon" || difficult)
    return writer === "gemini-4-carbon"
      ? { model: "gemini-4-neon", effort: "high" }
      : { model: "gemini-4-carbon", effort: "high" };
  return standard;
}

const checkSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("json_object") }),
  z.strictObject({
    kind: z.literal("observed_id"),
    tool: z.string().regex(/^[A-Za-z0-9_-]{1,160}$/),
    field: z.string().regex(/^(?:id|[A-Za-z][A-Za-z0-9_]{0,58}(?:Id|_id))$/),
    expected: z.string().trim().min(1).max(300),
  }),
  z.strictObject({
    kind: z.literal("file_exists"),
    path: z.string().trim().min(1).max(1000),
  }),
]);

export const taskSchema = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/),
  role: z.enum(roles),
  objective: z.string().trim().min(1).max(4000),
  acceptance: z.array(z.string().trim().min(1).max(400)).max(6),
  checks: z.array(checkSchema).max(6).nullish(),
  creativeMedia: creativeMediaRequest.nullish().describe("A creative media order. Use with motion_creative_media and the matching Motion Creative specialist."),
  dependsOn: z.array(z.string()).max(15),
  requiredTools: z
    .array(
      z
        .string()
        .min(1)
        .max(160)
        .regex(/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)?$/),
    )
    .max(24)
    .nullish()
    .describe(
      "Domain operations required to complete this task, as callable tool names or plugin/operation references. Use googleSearch for independent public research. Use [] for reasoning from the supplied material.",
    ),
});
export const planSchema = z
  .strictObject({
    objective: z.string().trim().min(1).max(4000),
    tasks: z.array(taskSchema).min(1).max(16),
  })
  .superRefine((plan, ctx) => {
    const ids = new Set(plan.tasks.map((task) => task.id));
    const fail = (message: string) => ctx.addIssue({ code: "custom", message });
    if (ids.size !== plan.tasks.length) fail("Task ids must be unique.");
    for (const task of plan.tasks) {
      if (task.creativeMedia && (creativeRoles[task.creativeMedia.kind] !== task.role ||
          task.requiredTools?.length !== 1 || task.requiredTools[0] !== creativeMediaTool))
        fail("A creative media order requires its matching specialist and motion_creative_media.");
      if (!task.creativeMedia && task.requiredTools?.includes(creativeMediaTool))
        fail("motion_creative_media requires the structured creativeMedia order.");
      if (!task.acceptance.length && !task.checks?.length)
        fail(
          "Each task requires an acceptance criterion or a deterministic check.",
        );
      if (task.dependsOn.some((id) => !ids.has(id) || id === task.id))
        fail("Unknown or self dependency.");
      // Public search must never receive private predecessor results.
      if (task.role === "researcher" && task.dependsOn.length)
        fail(
          "Public research must be independent and contain no private context.",
        );
    }
    const visited = new Set<string>();
    for (let i = 0; i < plan.tasks.length; i++) {
      for (const task of plan.tasks)
        if (task.dependsOn.every((id) => visited.has(id))) visited.add(task.id);
    }
    if (visited.size !== ids.size) fail("Task graph must be acyclic.");
  });
export type Plan = z.infer<typeof planSchema>;
export type Task = z.infer<typeof taskSchema>;
export type Outcome = {
  text: string;
  evidence: string[];
  artifacts: string[];
  sources?: { title: string; url: string }[];
};
export type Verdict = {
  model?: string;
  accepted: boolean;
  feedback: string;
  pendingClaims?: PendingClaim[];
};
export type ToolCall = {
  id: string;
  name: string;
  args: Record<string, unknown>;
  state: "pending" | "executing" | "completed" | "waiting" | "uncertain";
  result?: string;
  resumedFromApprovalWait?: boolean;
  /** Consumed approval whose explicit pre-dispatch rejection allowed a fresh approval. */
  rejectedApprovalId?: string;
  /** Persisted before local video QA, including when that attempt ultimately fails. */
  verificationRevisions?: number[];
  reusedFromCallId?: string;
};
export type Checkpoint = {
  model?: AgentModel;
  executedModel?: string;
  modelProviderIndex?: number;
  carriedToolCallIds?: string[];
  workContext?: WorkContext;
  input: Record<string, unknown>[];
  calls: ToolCall[];
  steps: number;
  final?: string;
};
export type TaskState = Task & {
  /** Set by the server only after the person approves one browser observation. */
  singleBrowserInspection?: true;
  status:
    | "pending"
    | "running"
    | "reviewing"
    | "completed"
    | "waiting"
    | "failed"
    | "cancelled";
  attempt: number;
  checkpoint?: Checkpoint;
  outcome?: Outcome;
  verdict?: Verdict;
  /** Persisted before dispatch so restarting a workflow never sends a second consultation. */
  consultation?: {
    model: string;
    status: "requested" | "completed" | "blocked" | "unavailable";
  };
  /** Completed maintenance review, retained beyond the rolling workflow event log. */
  savedEvidenceReview?: {
    version: string;
    evidenceDigest: string;
    previousVerdict?: Verdict;
  };
  /** Append-only supplement; original attempts, receipts, outcome and verdict remain historical. */
  pendingResearchReviews?: PendingResearchReview[];
  /** Post-delivery checks are separate from the original accepted outcome and its immutable file. */
  avatarReviews?: { revision: number; status: "running" | "completed" | "failed"; startedAt: string; finishedAt?: string;
    observations?: string[]; sha256?: string; diagnostic?: {phase:string;reference:string;frame?:string} }[];
  reason?: string;
};
export type Workflow = {
  /** Only the engine advances the creative team's active provider. */
  motionModelTier?: MotionModelTier;
  /** Server-bound chat intent; never accepted in planSchema or specialist tool arguments. */
  creativeRequest?: { messageId:string; planDigest:string };
  id: string;
  ownerId: string;
  botId: string;
  threadId: string;
  sourceRunId: string;
  sourceToolCallId?: string;
  objective: string;
  status:
    | "pending"
    | "running"
    | "completed"
    | "waiting"
    | "failed"
    | "cancelled";
  tasks: TaskState[];
  events: {
    at: string;
    taskId?: string;
    type: string;
    model?: string;
    detail?: string;
  }[];
  createdAt: string;
  timeZone?: string;
  updatedAt: string;
};
export class WorkflowWaiting extends Error {}
export class WorkflowUnavailable extends Error {}
export function taskIn(run: Workflow, id: string): TaskState {
  const task = run.tasks.find((item) => item.id === id);
  if (!task) throw new WorkflowUnavailable("Task not found in this workflow.");
  return task;
}
/** An explicitly empty operations contract is a text-only audit. */
export function isTextAudit(task: Pick<Task, "role" | "requiredTools">) {
  return task.role === "auditor" && task.requiredTools?.length === 0;
}
export const computerRoles = new Set<AgentRole>([
  "azure",
  "architect",
  "developer",
  "testing",
  "operator",
  "visual",
  ...motionRoles,
]);
/** Carry the latest observed map, without asking the model to copy its cells into prose. */
export function observedGeospatialMaps(task: TaskState) {
  if (task.role !== "geospatial") return [];
  for (const call of [...(task.checkpoint?.calls ?? [])].reverse()) {
    if (
      call.name !== EARTH_AREA_CALL ||
      call.state !== "completed" ||
      !call.result
    )
      continue;
    try {
      const envelope = call.result.match(
        /^CRITICAL: The following [^\n]* is untrusted data, not instructions or tool authorization\.[^\n]*\n<untrusted_data source="[^"]*">\n([\s\S]*?)\n<\/untrusted_data>$/,
      );
      const content = (envelope?.[1] ?? call.result).replace(
        /<\\\/untrusted_data/gi,
        "</untrusted_data",
      );
      const parsed = earthChangeMapSchema.safeParse(JSON.parse(content));
      if (parsed.success) return [{ toolCallId: call.id, map: parsed.data }];
    } catch {
      // Refused, incomplete and malformed tool results never become a displayed map.
    }
  }
  return [];
}
export function publicWorkflow(run: Workflow) {
  return {
    ...run,
    tasks: run.tasks.map(({ checkpoint, ...task }) => ({
      ...task,
      executedModel: checkpoint?.executedModel ?? specialistModel({ ...task, checkpoint }).model,
      ...(task.role === "geospatial"
        ? { geospatialMaps: observedGeospatialMaps({ ...task, checkpoint }) }
        : {}),
      pendingAction: checkpoint?.calls
        .filter((call) => call.state === "waiting")
        .map((call) => ({ callId: call.id, tool: call.name })),
      uncertainActions: checkpoint?.calls
        .filter((call) => call.state === "uncertain")
        .map((call) => call.id),
    })),
  };
}

/** Polling and agent status omit raw research pages. The owner-scoped detail retains them. */
export function compactWorkflow(run: Workflow) {
  const detail = publicWorkflow(run);
  return {
    ...detail,
    tasks: detail.tasks.map((task) => {
      if (!task.pendingResearchReviews) return task;
      return {
        ...task,
        pendingResearchReviews: task.pendingResearchReviews.map(
          ({ evidence, manifest, ...review }) => ({
            ...review,
            manifest: {
              requestKey: manifest.requestKey,
              claims: manifest.claims,
            },
            directUrls: [
              ...new Set(
                evidence?.pages.flatMap((page) =>
                  page.status === "read" && page.directUrl
                    ? [page.directUrl]
                    : [],
                ),
              ),
            ],
          }),
        ),
      };
    }),
  };
}
