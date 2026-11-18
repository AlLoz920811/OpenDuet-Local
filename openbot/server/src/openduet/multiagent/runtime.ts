import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { RunAgentInput } from "@ag-ui/client";
import { agentExecutionSignal } from "@openbot/shared/agent-execution";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import {
  type HeadlessTool,
  HeadlessToolSuspension,
} from "@openbot/toolkit/headless-tools";
import { z } from "zod";
import { headlessTurnRefusal } from "../../admin/controls";
import { isApprovalRecheck } from "../../approvals/service";
import { ApprovalRefusedError } from "../../approvals/types";
import type { AuditInitiator } from "../../audit";
import type { Database } from "../../db/client";
import { latestUserText } from "../../plugins/selection";
import { registerUsageModel } from "../model-catalog";
import { createResearcher } from "../specialists";
import type { AzureSkill } from "./azure";
import {
  agentModels,
  computerRoles,
  planSchema,
  compactWorkflow,
  type TaskState,
  taskIn,
  WorkflowUnavailable,
} from "./contracts";
import {
  checkDelegationCapabilities,
  delegationGuidance,
  routeDelegation,
} from "./delegation";
import { createWorkflowEngine, pendingResearchBaseline } from "./engine";
import { createPendingClaimEvaluator } from "./pending-claims";
import { candidateOfficialUrls, collectPendingOfficialEvidence, urlsInResearchText } from "./pending-research-sources";
import { documentResource } from "./document-resource";
import {
  createModelCall,
  createModelReadiness,
  type ModelCall,
} from "./models";
import {
  assignedMotionSkills,
  createMotionSkillTools,
  isMotionRole,
  type MotionSkill,
  motionDelegationGuidance,
  motionGenerationRef,
  motionProfiles,
  motionRoles,
} from "./motion";
import { workflowProgressResult } from "./progress-result";
import { createAgentRunner, createEvaluator, roleAllowsTool } from "./runners";
import { createWorkflowStore, type Scope } from "./store";
import { workflowToolOutput } from "./tool-output";
import { createVertexModelCall } from "./vertex-model";

export type RunContext = {
  input: Pick<RunAgentInput, "threadId" | "runId" | "messages">;
  initiator: AuditInitiator;
  signal?: AbortSignal;
};
const reference = z.strictObject({ workflowId: z.string().uuid() });
const claimReviewReference = reference.extend({
  taskId: z.string().min(1).max(40),
  targetClaimIds: z.array(z.string().min(1).max(80)).min(1).max(48).optional()
    .describe("Only the stored pending IDs relevant to this request. Omit to review all open claims."),
});
export const resumeReference = reference
  .extend({
    retryFailedTaskIds: z.array(z.string().min(1)).min(1).max(16).optional(),
    resumeInstructions: z.string().trim().min(1).max(4000).optional(),
  })
  .superRefine((value, context) => {
    if (
      value.resumeInstructions !== undefined &&
      !value.retryFailedTaskIds?.length
    )
      context.addIssue({
        code: "custom",
        path: ["retryFailedTaskIds"],
        message: "Resume instructions require explicit failed task IDs.",
      });
  });
export const actionReference = z.strictObject({
  workflowId: z.string().uuid(),
  taskId: z.string(),
  callId: z.string(),
});
export function createMultiAgentRuntime(deps: {
  database: Database;
  key: string;
  project: string;
  azureSkillsFor?: (ownerId: string, botId: string) => Promise<AzureSkill[]>;
  motionSkillsFor?: (ownerId: string, botId: string) => Promise<MotionSkill[]>;
  availableToolsFor?: (
    ownerId: string,
    botId: string,
  ) => Promise<{ name: string; ref?: string }[]>;
  toolsFor: (
    scope: Scope,
    task: TaskState,
    context: RunContext,
    nested: boolean,
  ) => Promise<HeadlessTool[]>;
}) {
  const store = createWorkflowStore(deps.database);
  const engine = createWorkflowEngine(store);
  const openaiCall = createModelCall(deps.key);
  const vertexCall = createVertexModelCall(deps.project);
  const call: ModelCall = (model, effort, body, signal) =>
    model === agentModels.geospatial.model
      ? vertexCall(model, effort, body, signal)
      : openaiCall(model, effort, body, signal);
  const readiness = createModelReadiness(call, deps.project);
  const research = createResearcher(deps.project);
  async function toolsFor(
    scope: Scope,
    task: TaskState,
    context: RunContext,
    nested: boolean,
  ) {
    const tools = await deps.toolsFor(scope, task, context, nested);
    if (isMotionRole(task.role))
      tools.push(
        ...createMotionSkillTools(
          task.role,
          () =>
            deps.motionSkillsFor?.(scope.ownerId, scope.botId) ??
            Promise.resolve([]),
        ),
      );
    return tools;
  }
  for (const [role, config] of Object.entries(agentModels))
    registerUsageModel({
      provider:
        role === "researcher" || role === "geospatial" ? "google" : "openai",
      model: config.model,
      role: `Multiagente: ${role}`,
      sourceId: "server",
    });
  function execute(
    scope: Scope,
    id: string,
    context: RunContext,
    retryFailedTaskIds: readonly string[] = [],
    resumeInstructions?: string,
  ) {
    const runner = createAgentRunner({
      ownerId: scope.ownerId,
      botId: scope.botId,
      call,
      research,
      tools: (task) => toolsFor(scope, task, context, true),
    });
    return engine.execute(
      scope,
      id,
      runner,
      createEvaluator(call, scope.ownerId, scope.botId),
      context.signal,
      retryFailedTaskIds,
      resumeInstructions,
    );
  }
  async function performAction(
    scope: Scope,
    args: unknown,
    context: RunContext,
  ) {
    const ref = actionReference.parse(args);
    const run = await store.get(scope, ref.workflowId);
    const task = run.tasks.find((task) => task.id === ref.taskId);
    const pending = task?.checkpoint?.calls.find(
      (call) => call.id === ref.callId,
    );
    if (!task || !pending)
      throw new WorkflowUnavailable("Pending action not found.");
    if (pending.state === "completed") return pending.result ?? "";
    if (run.status !== "waiting")
      throw new WorkflowUnavailable(
        "The workflow is not waiting for an action.",
      );
    if (pending.state !== "waiting")
      throw new WorkflowUnavailable("This action cannot be replayed safely.");
    const tool = (await toolsFor(scope, task, context, false)).find(
      (tool) => tool.definition.name === pending.name,
    );
    if (!tool) throw new WorkflowUnavailable("This tool is no longer granted.");
    // Existing approval revalidation must reach the real gateway without mutating workflow state.
    if (isApprovalRecheck())
      return tool.execute(pending.args, {
        toolCallId: pending.id,
        signal: context.signal ?? new AbortController().signal,
      });
    const lease = randomUUID();
    if (!(await store.acquire(scope, run.id, lease)))
      throw new WorkflowUnavailable("This workflow is busy.");
    const controller = new AbortController();
    const heartbeat = setInterval(() => {
      void store
        .renew(scope, run.id, lease)
        .then((owned) => {
          if (!owned) controller.abort();
        })
        .catch(() => controller.abort());
    }, 15000);
    const signal = agentExecutionSignal(
      60000,
      context.signal
        ? AbortSignal.any([context.signal, controller.signal])
        : controller.signal,
    );
    let dispatched = false;
    const update = (
      state: "executing" | "waiting" | "completed" | "uncertain",
      result?: string,
    ) =>
      store.update(
        scope,
        run.id,
        (doc) => {
          const checkpoint = taskIn(doc, task.id).checkpoint;
          const item = checkpoint?.calls.find((c) => c.id === pending.id);
          if (!checkpoint || !item)
            throw new WorkflowUnavailable("Pending action is missing.");
          item.state = state;
          if (result !== undefined) {
            item.result = result;
            item.resumedFromApprovalWait = true;
            checkpoint.input.push({
              type: "function_call_output",
              call_id: item.id,
              output: JSON.stringify({
                result,
                workflowContext:
                  "This action resumed after a pause for approval through the governed gateway.",
              }),
            });
          }
        },
        lease,
      );
    try {
      // Approval and tool discovery may have yielded while another request settled this call.
      const fresh = await store.get(scope, run.id);
      const current = taskIn(fresh, task.id).checkpoint?.calls.find(
        (c) => c.id === pending.id,
      );
      if (current?.state === "completed") return current.result ?? "";
      if (fresh.status !== "waiting" || current?.state !== "waiting")
        throw new WorkflowUnavailable(
          "Esta acción ya no está pendiente de ejecución.",
        );
      const resource = computerRoles.has(task.role)
        ? "computer:shared"
        : documentResource(current.name, current.args);
      if (resource) {
        const waitUntil = Date.now() + 30000;
        while (!(await store.acquireResource(resource, lease))) {
          if (Date.now() >= waitUntil)
            throw new WorkflowUnavailable(
              "Otra tarea sigue utilizando el mismo recurso. La acción está pendiente.",
            );
          await delay(250, undefined, { signal });
        }
      }
      signal.throwIfAborted();
      const claimed = await update("executing");
      if (claimed.status === "cancelled")
        throw new WorkflowUnavailable("La tarea fue cancelada.");
      dispatched = true;
      const result = await tool.execute(pending.args, {
        toolCallId: pending.id,
        signal,
      });
      const content =
        typeof result === "string" ? result : JSON.stringify(result);
      if (content.startsWith("Refused."))
        throw new ApprovalRefusedError(content);
      await update("completed", workflowToolOutput(pending.name, content));
      return JSON.stringify({
        workflowId: run.id,
        taskId: task.id,
        completed: true,
        result: content,
        next: "resume_multi_agent_workflow",
      });
    } catch (error) {
      if (dispatched)
        await update(
          error instanceof HeadlessToolSuspension ||
            error instanceof ApprovalRefusedError
            ? "waiting"
            : "uncertain",
        );
      throw error;
    } finally {
      clearInterval(heartbeat);
      try {
        await store.releaseResources(lease);
      } finally {
        await store.release(scope, run.id, lease);
      }
    }
  }
  function tools(scope: Scope, context: RunContext): GrantedTool[] {
    return [
      {
        name: "run_multi_agent_workflow",
        ref: "bot/run_multi_agent_workflow",
        initiator: context.initiator,
        description:
          delegationGuidance +
          " " +
          motionDelegationGuidance +
          " " +
          `Act as the orchestrator: delegate a bounded DAG to independent agents with persistent state and evaluation. For coding, research, architecture, extraction, browser or multi-step work prefer this over doing the work yourself or start_task. Always delegate Azure inventory, spending, quotas, infrastructure and deployment requests to azure=${agentModels.azure.model} high. Azure receives its assigned Azure skills, scoped live resource/cost query tools and approved computer tools. Combine related resource and cost queries in one Azure task and present both accepted results in this same chat. For closing or reviewing a previous temporary-group test without creating resources, delegate recovery through azure_read_test_evidence: it reads the scoped server journal without Azure calls, even after the mutation grant is revoked, and needs no workflow ID or manually copied file. Do not invent exclusive-tool criteria that conflict with required role preparation; a read-only request forbids mutations, not local guidance reads. After acceptance, immediately summarize the returned evidence and workflow ID in this chat; do not ask the person to retrieve an ID or restate results already returned. Preserve requested subscription, period and read-only scope; never ask for login before Azure checks its available tools. Always delegate operational geospatial requests to geospatial, including a single route, live traffic, place search, weather or Earth AI analysis. Roles: architect=${agentModels.architect.model}, developer/operator/productivity=${agentModels.developer.model}, visual=gpt-6.1-terra, memory=gpt-6-luna, researcher=gemini-4-argon+Google Search, geospatial=gemini-3.8-flash+all granted Google Routes/Maps/weather/Earth Engine tools. Geospatial can resolve names and Maps URLs, search places and places along routes, compute traffic routes, retrieve weather, sample AlphaEarth and compare points or areas across years. Give geospatial the location, dates and desired output; preserve its returned evidence and map data for rendering without repeating API calls. Include only necessary roles, explicit acceptance criteria for work within each specialist's responsibility, and predecessor ids. The engine automatically evaluates structured specialist results and returns the workflow ID and status to you. Never make a specialist's acceptance depend on calling an evaluator, approving itself, or publishing the final answer in chat; those are engine/orchestrator responsibilities. Research objectives must contain public information only and have no dependencies. Agents cannot delegate recursively. Returns verified results or a precise waiting state. For pendingAction call perform_workflow_action, then resume_multi_agent_workflow. Never claim a waiting or failed task succeeded.`,
        parameters: planSchema,
        execute: async (args) => {
          const plan = planSchema.parse(args);
          const key = createHash("sha256")
            .update(JSON.stringify({ run: context.input.runId, plan }))
            .digest("hex");
          let run = await store.byRequestKey(scope, key);
          if (!run) {
            const routed = routeDelegation(
              plan,
              latestUserText(context.input.messages),
            );
            await checkDelegationCapabilities(
              routed,
              (task) => toolsFor(scope, task, context, true),
              Boolean(deps.project.trim()),
            );
            run = await store.create(scope, key, context.input.runId, routed);
          }
          return JSON.stringify(
            workflowProgressResult(await execute(scope, run.id, context)),
          );
        },
      },
      {
        name: "resume_multi_agent_workflow",
        ref: "bot/resume_multi_agent_workflow",
        initiator: context.initiator,
        description:
          "Resume a persisted workflow in this conversation after its pending action completed or a model/policy became available. For a terminal provider failure, explicitly supply retryFailedTaskIds with only the failed task IDs after resolving the cause or requesting a bounded retry. Optionally supply resumeInstructions (1–4000 characters) to append auditable guidance to those failed specialists only; it preserves the original objective, cost limits, tool grants, approvals and history. This guidance is not supported by the external researcher. An input-budget failure is not a temporary quota issue: do not retry it until the input has been repaired or compacted and verified to fit. Keep the same workflow: completed tasks and saved tool results are never repeated. Cancelled, evaluated, step-exhausted tasks and uncertain/executing/approval-waiting actions cannot be retried this way. Omit retryFailedTaskIds and resumeInstructions for normal waiting-workflow resume.",
        parameters: resumeReference,
        execute: async (args) => {
          const ref = resumeReference.parse(args);
          return JSON.stringify(
            workflowProgressResult(
              await execute(
                scope,
                ref.workflowId,
                context,
                ref.retryFailedTaskIds,
                ref.resumeInstructions,
              ),
            ),
          );
        },
      },
      {
        name: "review_pending_research_claims",
        ref: "bot/review_pending_research_claims",
        initiator: context.initiator,
        description:
          "When the person requests verification of outstanding claims from a saved research task, use this tool in the original conversation. It loads the recorded pending claims, preserves resolved findings, and checks only official publisher pages. It never reads RSS or runs the original workflow. You may give the person the saved results, citations and any remaining gaps.",
        parameters: claimReviewReference,
        execute: async (args) => {
          const ref = claimReviewReference.parse(args);
          const run = await store.get(scope, ref.workflowId);
          const task = taskIn(run, ref.taskId);
          const seed = task.pendingResearchReviews?.[0]?.manifest;
          const claims =
            seed?.claims ??
            task.verdict?.pendingClaims?.map((claim) => ({
              ...claim,
              status: "pending" as const,
            }));
          if (!claims?.length)
            throw new WorkflowUnavailable(
              "La tarea carece de afirmaciones pendientes registradas.",
            );
          const userText = latestUserText(context.input.messages);
          const supplied = urlsInResearchText(userText);
          const prior =
            task.pendingResearchReviews?.at(-1)?.manifest.sourceUrls ?? [];
          const sourceUrls = candidateOfficialUrls(task, [...supplied, ...prior]);
          const key =
            "chat-" +
            createHash("sha256")
              .update(JSON.stringify([context.input.runId, ref.targetClaimIds?.toSorted()]))
              .digest("hex")
              .slice(0, 32);
          const manifest = task.pendingResearchReviews?.find(
            (r) => r.manifest.requestKey === key,
          )?.manifest ?? {
            requestKey: key,
            expectedEvidenceDigest: pendingResearchBaseline(run, task),
            claims,
            sourceUrls,
            targetClaimIds: ref.targetClaimIds,
          };
          const updated = await engine.reviewPendingResearchClaims(
            scope,
            run.id,
            task.id,
            manifest,
            async (pending, signal) => {
              const denial = await headlessTurnRefusal({
                ownerUserId: scope.ownerId,
                agentId: scope.botId,
                model: `openai/${agentModels.evaluator.model}`,
              });
              if (denial) throw new WorkflowUnavailable(denial);
              return collectPendingOfficialEvidence(
                task,
                manifest.sourceUrls ?? [],
                pending,
                signal,
                "passageQueries" in manifest ? manifest.passageQueries : undefined,
              );
            },
            createPendingClaimEvaluator(call, scope.ownerId, scope.botId),
            context.signal,
          );
          const reviews = taskIn(updated, task.id).pendingResearchReviews ?? [];
          const findings = new Map(
            reviews.flatMap((r) => r.findings ?? []).map((f) => [f.id, f]),
          );
          return JSON.stringify({
            workflowId: run.id,
            taskId: task.id,
            claims: claims.map((c) => ({
              id: c.id,
              statement: c.statement,
              status: c.status,
              ...("reference" in c ? { reference: c.reference } : {}),
              ...findings.get(c.id),
            })),
          });
        },
      },
      {
        name: "get_multi_agent_workflow",
        ref: "bot/get_multi_agent_workflow",
        initiator: context.initiator,
        description:
          "Read the saved tasks, models, evaluations, results and pending actions for a workflow in this conversation.",
        parameters: reference,
        execute: async (args) =>
          JSON.stringify(
            compactWorkflow(
              await store.get(scope, reference.parse(args).workflowId),
            ),
          ),
      },
      {
        name: "cancel_multi_agent_workflow",
        ref: "bot/cancel_multi_agent_workflow",
        initiator: context.initiator,
        description:
          "Cancel remaining workflow work when the person asks. Completed effects are not undone.",
        parameters: reference,
        execute: async (args) =>
          JSON.stringify(
            workflowProgressResult(
              await engine.cancel(scope, reference.parse(args).workflowId),
            ),
          ),
      },
      {
        name: "perform_workflow_action",
        ref: "bot/perform_workflow_action",
        initiator: context.initiator,
        description:
          "Perform the exact stored pending specialist action, through the existing permission and approval gate. Supply only the ids from pendingAction. It may show the normal approval card. After completion resume the workflow. Never modify or invent action arguments.",
        parameters: actionReference,
        execute: (args) =>
          performAction(scope, args, context).then((value) =>
            typeof value === "string" ? value : JSON.stringify(value),
          ),
      },
    ];
  }
  return {
    store,
    engine,
    readiness,
    tools,
    execute,
    performAction,
    models: agentModels,
    skillAssignments: async (ownerId: string, botId = "openduet") => {
      const granted = (await deps.motionSkillsFor?.(ownerId, botId)) ?? [];
      return {
        azure: ((await deps.azureSkillsFor?.(ownerId, botId)) ?? []).map(
          ({ slug, title }) => ({ slug, title }),
        ),
        ...Object.fromEntries(
          motionRoles.map((role) => [
            role,
            assignedMotionSkills(role, granted).map(({ slug, title }) => ({
              slug,
              title,
            })),
          ]),
        ),
      };
    },
    profileAssignments: async (ownerId: string, botId = "openduet") => {
      const granted = (await deps.motionSkillsFor?.(ownerId, botId)) ?? [];
      const available = (await deps.availableToolsFor?.(ownerId, botId)) ?? [];
      return motionRoles.map((role) => {
        const profile = motionProfiles[role];
        const skills = assignedMotionSkills(role, granted);
        const roleTools = available.filter((tool) =>
          roleAllowsTool(role, tool.name, false, tool.ref),
        );
        const generationRef = motionGenerationRef(role);
        return {
          role,
          displayName: profile.displayName,
          ...agentModels[role],
          purpose: profile.purpose,
          skills: skills.map(({ slug, title }) => ({ slug, title })),
          missingSkills: profile.skills.filter(
            (slug) => !skills.some((skill) => skill.slug === slug),
          ),
          tools: [
            ...roleTools,
            { name: "motion_list_skills" },
            { name: "motion_read_skill" },
          ],
          toolStatus: deps.availableToolsFor
            ? "grant_snapshot_execution_still_gated"
            : "not_checked",
          limitations: [
            "Tool exposure is not an execution check. Computer shell depends on the configured backend: managed computers may support it, while Local Chrome disables it. Host Access is separate and requires an active native connection, explicit folder grants and confirmation; its commands run offline.",
          ],
          requiredCapabilities: profile.capabilities.map((capability) => ({
            capability,
            nativeConnector:
              (capability === "blender" &&
                roleTools.some((tool) =>
                  tool.ref?.startsWith("blender-local/"),
                )) ||
              ((capability === "higgsfield" ||
                capability === "image-generation") &&
                generationRef !== undefined &&
                roleTools.some((tool) => tool.ref === generationRef))
                ? "granted_requires_status_check"
                : "not_configured",
            alternative:
              "Verify the granted browser, desktop or isolated computer environment before execution.",
          })),
        };
      });
    },
  };
}
export type MultiAgentRuntime = ReturnType<typeof createMultiAgentRuntime>;
