import {
  EARTH_AREA_CALL,
  earthChangeMapSchema,
} from "@openbot/shared/earth-change-map";
import { z } from "zod";
import { openDuetModels } from "../model-selection";
import { motionModels, motionRoles } from "./motion";
import type { PendingClaim } from "./pending-claims";
import type { PendingResearchReview } from "./pending-research-review";

export const roles = [
  "architect",
  "developer",
  "researcher",
  "geospatial",
  "azure",
  "operator",
  "visual",
  "memory",
  "productivity",
  ...motionRoles,
] as const;
export type AgentRole = (typeof roles)[number];
export const agentModels = {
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
  ...motionModels,
} as const;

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
  reusedFromCallId?: string;
};
export type Checkpoint = {
  input: Record<string, unknown>[];
  calls: ToolCall[];
  steps: number;
  final?: string;
};
export type TaskState = Task & {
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
  /** Completed maintenance review, retained beyond the rolling workflow event log. */
  savedEvidenceReview?: {
    version: string;
    evidenceDigest: string;
    previousVerdict: Verdict;
  };
  /** Append-only supplement; original attempts, receipts, outcome and verdict remain historical. */
  pendingResearchReviews?: PendingResearchReview[];
  reason?: string;
};
export type Workflow = {
  id: string;
  ownerId: string;
  botId: string;
  threadId: string;
  sourceRunId: string;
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
export const computerRoles = new Set<AgentRole>([
  "azure",
  "architect",
  "developer",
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
