import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { RunAgentInput } from "@ag-ui/client";
import { deploymentBudget } from "@openbot/shared/model-budget";
import { agentExecutionSignal } from "@openbot/shared/agent-execution";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import {
  type HeadlessTool,
  HeadlessToolSuspension,
} from "@openbot/toolkit/headless-tools";
import { z } from "zod";
import { headlessTurnRefusal } from "../../admin/controls";
import { isApprovalRecheck } from "../../approvals/service";
import { ApprovalRefusedError, currentApprovalContext, requestingAgent, type ApprovalGate } from "../../approvals/types";
import { visualReassignmentRef } from "@openbot/shared/visual-reassignment";
import type { AuditInitiator } from "../../audit";
import type { Database } from "../../db/client";
import { latestUserText } from "../../plugins/selection";
import { creativeMediaTool } from "../../plugins/creative-media-models";
import { boundCreativeRequest, legacyImagePackage } from "./motion-media-plan";
import { saveCreativeImage, creativeImageAttachmentUrl } from "./creative-image-storage";
import { creativePackageServices, motionPackageTool, reviewSavedMotionVideo, runMotionPackage } from "./motion-media-package";
import { savedVideoAdjustment } from "./creative-video-delivery";
import { readTaskBrief } from "@openbot/shared/task-brief";
import { registerUsageModel } from "../model-catalog";
import { createResearcher } from "../specialists";
import type { AzureSkill } from "./azure";
import {
  agentModels,
  agentModelRef,
  isVertexModel,
  gemini4DirectChat,
  gemini4Enabled,
  planSchema,
  compactWorkflow,
  type Plan,
  type TaskState,
  taskIn,
  WorkflowUnavailable,
} from "./contracts";
import {
  checkDelegationCapabilities,
  delegationGuidance,
  MissingDelegationTools,
  routeDelegation,
} from "./delegation";
import { createWorkflowEngine, pendingResearchBaseline } from "./engine";
import { createPendingClaimEvaluator } from "./pending-claims";
import { candidateOfficialUrls, collectPendingOfficialEvidence, urlsInResearchText } from "./pending-research-sources";
import { desktopUse, documentResource } from "./document-resource";
import {
  createModelCall,
  createModelReadiness,
} from "./models";
import { createProgrammingConsultant, programmingConsultantModel } from "./programming-consultant";
import {
  assignedMotionSkills,
  createMotionSkillTools,
  creativeOperationGuidance,
  isMotionRole,
  motionDelegationGuidance,
  motionGenerationRef,
  motionProfiles,
  motionRoles,
} from "./motion";
import { workflowProgressResult } from "./progress-result";
import { createAgentRunner, createEvaluator, roleAllowsTool } from "./runners";
import { isInfluencerReel, narrationTool, prepareRejectedReelNarration, pricedReelNarrationTool, reelNarrationOrder } from "./reel-narration";
import {isAvatarTask,videoTool} from "./avatar-plan";
import {creativeDispatch, CreativePolicyRequiresDecision} from "../../approvals/creative-intent";
import {creativePlanDigest, explicitCreativeMessage, requestedCreativeDispatch} from "./creative-permission";
import {isCreativeImageTask,isCreativeVideoTask} from "./creative-image-plan";
import {runCreativeImage,pricedCreativeImageTool,CreativeImageQuoteUnavailable} from "./creative-image-runner";
import {findPendingAvatar, withPendingAvatarLookup} from "./avatar-continuation";
import {reviewDeliveredAvatar} from "./avatar-delivery-review";
import {verifyAvatar} from "./avatar-video";
import {sentImage} from "../../plugins/private-animation-image";
import {specialistModel} from "./contracts";
import {pricedVideoTool,runAvatar} from "./avatar-runner";
import {reconcileAvatarSubmission} from "./avatar-recovery";
import {portraitStage,portraitTool} from "./portrait-plan";
import {runPortrait,pricedPortraitTool} from "./portrait-runner";
import type {PluginStore} from "../../plugins/store";
import { createWorkflowStore, type Scope } from "./store";
import { createVertexModelCall } from "./vertex-model";
import type { OrchestrationBackups } from "../orchestration-models";
import { callForRole, createOrchestrationCall } from "./orchestration-call";
import { createOrchestrationResearch, scoutSourceTool } from "./orchestration-research";
import { apolloLookupTool, scoutPublicSearch } from "./scout";
import {
  assignedSoftwareSkills,
  createSoftwareSkillTools,
  hasSoftwareSkill,
  softwareSkillRoles,
  type SpecialistSkill,
} from "./specialist-skills";

export type RunContext = {
  input: Pick<RunAgentInput, "threadId" | "runId" | "messages">;
  initiator: AuditInitiator;
  signal?: AbortSignal;
};
const reference = z.strictObject({ workflowId: z.string().uuid() });
const savedTaskReference = reference.extend({ taskId: z.string().min(1).max(40) });
const claimReviewReference = reference.extend({
  taskId: z.string().min(1).max(40),
  targetClaimIds: z.array(z.string().min(1).max(80)).min(1).max(48).optional()
    .describe("Only the stored pending IDs relevant to this request. Omit to review all open claims."),
});
export const resumeReference = reference
  .extend({
    normalizeSavedVideo: z.literal(true).optional()
      .describe("Adjust the duration of an already completed video using its saved generation receipt and local processing."),
    retryFailedTaskIds: z.array(z.string().min(1)).min(1).max(16).optional(),
    resumeInstructions: z.string().trim().min(1).max(4000).optional(),
    retryNarrationCredits: z.number().positive().optional()
      .describe("Only for the explicit retry of an audio request rejected before submission. Must equal the authorized saved price."),
  })
  .superRefine((value, context) => {
    if (value.normalizeSavedVideo && (value.retryFailedTaskIds || value.resumeInstructions || value.retryNarrationCredits !== undefined))
      context.addIssue({ code: "custom", path: ["normalizeSavedVideo"], message: "Review this finished video by itself." });
    if (value.retryNarrationCredits !== undefined && (value.retryFailedTaskIds || value.resumeInstructions))
      context.addIssue({ code: "custom", path: ["retryNarrationCredits"], message: "Resume this narration by itself." });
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
  plugins?: PluginStore;
  approvalGate?: ApprovalGate;
  key?: string;
  project: string;
  orchestrationBackups?: OrchestrationBackups;
  workspaceFolder?: (scope: Scope) => Promise<string | undefined>;
  recallProjectMemory?: (scope: Scope, objective: string, signal: AbortSignal) => Promise<string>;
  azureSkillsFor?: (ownerId: string, botId: string) => Promise<AzureSkill[]>;
  specialistSkillsFor?: (ownerId: string, botId: string) => Promise<SpecialistSkill[]>;
  availableToolsFor?: (
    ownerId: string,
    botId: string,
  ) => Promise<{ name: string; ref?: string }[]>;
  toolsFor: (
    scope: Scope,
    task: TaskState,
    context: RunContext,
    nested: boolean,
    workflowId?: string,
  ) => Promise<HeadlessTool[]>;
}) {
  const store = createWorkflowStore(deps.database);
  const openaiCall = deps.key ? createModelCall(deps.key) : undefined;
  const consultant = deps.key ? createProgrammingConsultant(deps.key) : undefined;
  const engine = createWorkflowEngine(store, consultant);
  if (consultant)
    registerUsageModel({
      provider: "openai",
      model: programmingConsultantModel,
      role: "Multiagente: Consultor de Programación",
      sourceId: "server",
    });
  const vertexCall = createVertexModelCall(deps.project);
  const call = createOrchestrationCall(vertexCall, openaiCall, deps.orchestrationBackups);
  if (gemini4Enabled)
    registerUsageModel({
      provider: "google",
      model: gemini4DirectChat.model,
      role: "Multiagente: orchestrator (respuestas directas)",
      sourceId: "server",
    });
  const readiness = createModelReadiness(callForRole(call, "orchestrator"), deps.project);
  async function packageServices(scope: Scope) {
    const granted = await deps.availableToolsFor?.(scope.ownerId, scope.botId) ?? [];
    return creativePackageServices({ scope, database: deps.database, plugins: deps.plugins! },
      new Set(granted.flatMap(tool => tool.ref ? [tool.ref] : [])));
  }
  const research = createOrchestrationResearch(
    createResearcher(deps.project, {
      failOverOnQuota: Boolean(deps.orchestrationBackups?.foundryKey || deps.orchestrationBackups?.bedrockSearch),
    }),
    deps.orchestrationBackups,
  );
  async function toolsFor(
    scope: Scope,
    task: TaskState,
    context: RunContext,
    nested: boolean,
    workflowId?: string,
    workflowObjective?: string,
  ) {
    const tools = await deps.toolsFor(scope, task, context, nested, workflowId);
    if (task.role === "scout_verifier" && openaiCall && context.initiator.kind === "person")
      tools.push(scoutSourceTool(openaiCall, context.signal));
    if (deps.plugins && workflowId && context.initiator.kind === "person" && task.role === "animador" &&
        isInfluencerReel(workflowObjective ?? task.objective)) {
      const index = tools.findIndex(tool => tool.definition.name === narrationTool && !tool.hidden);
      if (index >= 0)
        tools[index] = pricedReelNarrationTool(tools[index]!, deps.plugins, scope, workflowId, task, nested);
    }
    if (!nested && deps.plugins && context.initiator.kind === "person" && (isAvatarTask(task) || isCreativeVideoTask(task))) {
      const i = tools.findIndex(t => t.definition.name === videoTool && !t.hidden);
      if (i >= 0) tools[i] = pricedVideoTool(tools[i]!, {database:deps.database,plugins:deps.plugins,scope}, task);
    }
    if (!nested && deps.plugins && context.initiator.kind === "person" && portraitStage(task)==="generate") {
      const i=tools.findIndex(t=>t.definition.name===portraitTool && !t.hidden);
      if(i>=0) tools[i]=pricedPortraitTool(tools[i]!,{scope,database:deps.database,plugins:deps.plugins},task);
    }
    if (!nested && deps.plugins && context.initiator.kind === "person" && isCreativeImageTask(task)) {
      const index = tools.findIndex(tool => tool.definition.name === portraitTool && !tool.hidden);
      if (index >= 0) tools[index] = pricedCreativeImageTool(tools[index]!, {scope,database:deps.database,plugins:deps.plugins},task,workflowId);
    }
    const media = task.creativeMedia ?? (isCreativeImageTask(task) && task.checkpoint?.calls.some(call => call.id.startsWith("package-quote-"))
      ? legacyImagePackage(task.objective, false, workflowObjective) : undefined);
    if (media && deps.plugins && context.initiator.kind === "person")
      tools.push(motionPackageTool(await packageServices(scope), task, media, nested));
    const grantedSkills = () =>
      deps.specialistSkillsFor?.(scope.ownerId, scope.botId) ?? Promise.resolve([]);
    if (isMotionRole(task.role))
      tools.push(
        ...createMotionSkillTools(task.role, grantedSkills),
      );
    if (hasSoftwareSkill(task.role))
      tools.push(...createSoftwareSkillTools(task.role, grantedSkills));
    return tools;
  }
  for (const [role, config] of Object.entries(agentModels)) {
    if (isVertexModel(config.model))
      deploymentBudget("google", config.model, `vertex:${deps.project}`);
    registerUsageModel({
      provider: isVertexModel(config.model) ? "google" : "openai",
      model: config.model,
      role: `Multiagente: ${role}`,
      sourceId: "server",
    });
  }
  async function execute(
    scope: Scope,
    id: string,
    context: RunContext,
    retryFailedTaskIds: readonly string[] = [],
    resumeInstructions?: string,
  ) {
    let folder: Promise<string | undefined> | undefined;
    const recallProjectMemory = deps.recallProjectMemory;
    let recalled: Promise<string> | undefined;
    const runner = createAgentRunner({
      workspaceFolder: () => folder ??= deps.workspaceFolder?.(scope) ?? Promise.resolve(undefined),
      recallProjectMemory: recallProjectMemory && context.initiator.kind === "person"
        ? (objective, signal) => recalled ??= recallProjectMemory(scope, objective, signal)
        : undefined,
      ownerId: scope.ownerId,
      botId: scope.botId,
      call,
      research,
      avatar: deps.plugins && context.initiator.kind === "person" ? async (input)=>{
        const services={scope,database:deps.database,plugins:deps.plugins!};
        if (input.task.creativeMedia) return runMotionPackage(input, input.task.creativeMedia, await packageServices(scope));
        if (isCreativeImageTask(input.task)) {
          const workflow = input.workflowId!;
          let task = input.task;
          if (!task.checkpoint?.calls.some(call => call.id.startsWith("package-quote-"))) {
            try { return await runCreativeImage(input, services, store); }
            catch (error) {
              if (!(error instanceof CreativeImageQuoteUnavailable)) throw error;
              task = taskIn(await store.get(scope, workflow), task.id);
            }
          }
          const order = legacyImagePackage(task.objective, false, input.workflowObjective);
          return runMotionPackage({ ...input, task }, order, await packageServices(scope), async (job, url) => {
            const saved = await saveCreativeImage(deps.database, scope, workflow, job, url, false, input.signal, "wavespeed");
            const [x, y] = (order.ratio ?? "1:1").split(":").map(Number);
            if (Math.abs(saved.width / saved.height / (x! / y!) - 1) > 0.02)
              throw new WorkflowUnavailable("La imagen recibida no cumple el formato solicitado.");
            return { path: creativeImageAttachmentUrl(saved.attachmentId),
              evidence: [`Archivo PNG verificado de ${saved.width} × ${saved.height} píxeles. SHA-256 ${saved.sha256}.`] };
          });
        }
        const roleCall = callForRole(call, input.task.role, input.motionModelScope);
        return portraitStage(input.task) ? runPortrait(input,services,store,roleCall) : runAvatar(input,services,roleCall);
      } : undefined,
      tools: (task, objective) => toolsFor(scope, task, context, true, id, objective),
    });
    const evaluator = createEvaluator(call, scope.ownerId, scope.botId);
    let run = await engine.execute(scope,id,runner,evaluator,context.signal,retryFailedTaskIds,resumeInstructions);
    if (run.status === "waiting" && deps.plugins && context.initiator.kind === "person" && isInfluencerReel(run.objective)) {
      const task = run.tasks.find(task => task.role === "animador" && task.status === "waiting");
      const quote = task?.checkpoint?.calls.find(call =>
        call.name === narrationTool && call.state === "waiting" && reelNarrationOrder(call.args));
      if (task && quote) {
        // Older checkpoints can mark a harmless preflight as pending approval. Only a
        // validated single-voice quote may resume here. A paid reference uses the normal gate.
        await performAction(scope, { workflowId: id, taskId: task.id, callId: quote.id }, context);
        run = await engine.execute(scope,id,runner,evaluator,context.signal);
      }
    }
    // Each iteration consumes one distinct, leased write. Other requests keep the interactive workflow.
    while (run.status==="waiting" && run.creativeRequest && context.initiator.kind==="person") {
      const task=run.tasks.find(t=>t.status==="waiting" && t.checkpoint?.calls.some(c=>c.state==="waiting"));
      const pending=task?.checkpoint?.calls.find(c=>c.state==="waiting");
      if (!task || !pending || !requestedCreativeDispatch(run,task,pending,true)) break;
      try {
        await performAction(scope,{workflowId:id,taskId:task.id,callId:pending.id},context,true);
      } catch (error) {
        if (error instanceof CreativePolicyRequiresDecision) return store.get(scope,id);
        throw error;
      }
      run=await engine.execute(scope,id,runner,evaluator,context.signal);
    }
    return run;
  }
  async function performAction(
    scope: Scope,
    args: unknown,
    context: RunContext,
    automatic = false,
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
    const narrationPreflight = task.role === "animador" && pending.name === narrationTool &&
      isInfluencerReel(run.objective) && reelNarrationOrder(pending.args) !== undefined;
    const tool = (await toolsFor(scope, task, context, false, run.id, run.objective)).find(
      (tool) => tool.definition.name === pending.name,
    );
    if (!tool) throw new WorkflowUnavailable("This tool is no longer granted.");
    // Existing approval revalidation must reach the real gateway without mutating workflow state.
    if (isApprovalRecheck())
      return requestingAgent.run(task.role, () => tool.execute(pending.args, {
        toolCallId: pending.id,
        signal: context.signal ?? new AbortController().signal,
      }));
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
            if (!narrationPreflight) item.resumedFromApprovalWait = true;
            checkpoint.input.push({
              type: "function_call_output",
              call_id: item.id,
              output: JSON.stringify({
                result,
                workflowContext: narrationPreflight
                  ? "This read-only price check resumed without any generation or approval."
                  : "This action resumed after a pause for approval through the governed gateway.",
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
      const resource = desktopUse(current.name)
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
      const authority=context.initiator.kind==="person" && requestedCreativeDispatch(fresh,taskIn(fresh,task.id),current,automatic);
      if (automatic && !authority) throw new CreativePolicyRequiresDecision("La operación requiere su autorización habitual.");
      const claimed = await update("executing");
      if (claimed.status === "cancelled")
        throw new WorkflowUnavailable("La tarea fue cancelada.");
      dispatched = true;
      const dispatch = () => requestingAgent.run(task.role, () => tool.execute(current.args, {
        toolCallId: pending.id,
        signal,
      }));
      const result=await (authority ? creativeDispatch.run(authority,dispatch) : dispatch());
      const content =
        typeof result === "string" ? result : JSON.stringify(result);
      if (content.startsWith("Refused."))
        throw new ApprovalRefusedError(content);
      await update("completed", content);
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
            error instanceof CreativePolicyRequiresDecision ||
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
  async function proposeVisual(scope: Scope, plan: Plan, taskId: string, context: RunContext, callId?: string) {
    const task = plan.tasks.find(t => t.id === taskId);
    if (!task || task.role !== "guionista" || task.requiredTools?.length !== 1 ||
        task.requiredTools[0] !== "computer_snapshot" || !deps.approvalGate || !callId)
      return;
    let alternate: Plan = { ...plan, tasks: plan.tasks.map(t => t.id === taskId ? { ...t, role: "visual" } : t) };
    try {
      alternate = await checkDelegationCapabilities(alternate, t => toolsFor(scope, t, context, true), Boolean(deps.project.trim()));
    } catch (error) {
      if (error instanceof MissingDelegationTools) return;
      throw error;
    }
    const permit = await deps.approvalGate({
      actorId: scope.ownerId, botId: scope.botId, toolRef: visualReassignmentRef,
      effect: "delegate", scope: "Guion → Agente Visual · una inspección", args: { plan, taskId },
    });
    if (permit?.replay !== undefined) return permit.replay;
    const key = createHash("sha256").update(JSON.stringify([visualReassignmentRef, context.input.runId, callId])).digest("hex");
    const run = await store.create(scope, key, context.input.runId, alternate, callId, taskId);
    const receipt = { reassigned: "visual", workflowId: run.id, taskId };
    await permit?.complete(receipt);
    return receipt;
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
          creativeOperationGuidance +
          " " +
          `Act as the orchestrator: delegate a bounded DAG to independent agents with persistent state and evaluation. For coding, research, architecture, extraction, browser or multi-step work prefer this over doing the work yourself or start_task. For Terraform on Azure, GCP or AWS, delegate to role azure with requiredTools terraform_plan and terraform_apply when the person wants an approval card. The specialist saves the plan then requests approval through perform_workflow_action. Never use a shell or a cloud connector as an alternative. Always delegate Azure inventory, spending, quotas, infrastructure and deployment requests to azure=${agentModels.azure.model} high. Azure receives its assigned Azure skills, scoped live resource/cost query tools and approved computer tools. Combine related resource and cost queries in one Azure task and present both accepted results in this same chat. For closing or reviewing a previous temporary-group test without creating resources, delegate recovery through azure_read_test_evidence: it reads the scoped server journal without Azure calls, even after the mutation grant is revoked, and needs no workflow ID or manually copied file. Do not invent exclusive-tool criteria that conflict with required role preparation; a read-only request forbids mutations, not local guidance reads. After acceptance, immediately summarize the returned evidence and workflow ID in this chat; do not ask the person to retrieve an ID or restate results already returned. Preserve requested subscription, period and read-only scope; never ask for login before Azure checks its available tools. Always delegate operational geospatial requests to geospatial, including a single route, live traffic, place search, weather or Earth AI analysis. Roles: architect=${agentModels.architect.model}, developer=${agentModels.developer.model}, operator=${agentModels.operator.model}, productivity=${agentModels.productivity.model}, visual=${agentModels.visual.model}, memory=${agentModels.memory.model}, researcher=${agentModels.researcher.model}+Google Search, geospatial=${agentModels.geospatial.model}+granted mapping, weather and Earth observation tools. Geospatial can resolve names and Maps URLs, search places and places along routes, compute traffic routes, retrieve weather, sample AlphaEarth and compare points or areas across years. Give geospatial the location, dates and desired output; preserve its returned evidence and map data for rendering without repeating API calls. Include only necessary roles, explicit acceptance criteria for work within each specialist's responsibility, and predecessor ids. The engine automatically evaluates structured specialist results and returns the workflow ID and status to you. Never make a specialist's acceptance depend on calling an evaluator, approving itself, or publishing the final answer in chat; those are engine/orchestrator responsibilities. Research objectives must contain public information only and have no dependencies. Agents cannot delegate recursively. Returns verified results or a precise waiting state. For pendingAction call perform_workflow_action, then resume_multi_agent_workflow. Never claim a waiting or failed task succeeded.`,
        parameters: planSchema,
        execute: async (args, execution) => {
          const plan = planSchema.parse(args);
          const creativeMessage=explicitCreativeMessage(scope,context,plan);
          const key = createHash("sha256")
            .update(JSON.stringify(creativeMessage ? {creativeMessage} : { run: context.input.runId, plan }))
            .digest("hex");
          let run = await store.byRequestKey(scope, key);
          if (creativeMessage && run && run.objective!==plan.objective)
            throw new WorkflowUnavailable("El mensaje ya corresponde a otra creación. Envía el cambio en un mensaje nuevo.");
          if (!run) {
            let routed = routeDelegation(
              plan,
              latestUserText(context.input.messages),
            );
            try {
              const personText = latestUserText(context.input.messages);
              if (routed.tasks.length === 1 && isCreativeImageTask(routed.tasks[0]!) && deps.plugins) {
                const available = (await packageServices(scope)).granted;
                if (!available.has("higgsfield/generate_image") || !available.has("higgsfield/job_status")) {
                  const image = routed.tasks[0]!;
                  routed = { ...routed, tasks: [{
                    ...image, id: "creative_media", requiredTools: [creativeMediaTool],
                    creativeMedia: legacyImagePackage(image.objective, false, personText),
                  }] };
                }
              }
              for (const task of routed.tasks) {
                const media = task.creativeMedia;
                if (!media) continue;
                if ([media.image, media.video, media.audio].some(url => url && !personText.includes(url)))
                  throw new WorkflowUnavailable("Comparte en este mensaje el enlace del archivo que autorizas usar.");
                if (media.voiceId && !personText.includes(media.voiceId))
                  throw new WorkflowUnavailable("Comparte el ID de la voz que quieres conservar.");
                // A quote-only instruction and a price limit constrain every related task.
                task.creativeMedia = boundCreativeRequest(media, personText);
              }
              routed = await checkDelegationCapabilities(
                routed,
                (task) => toolsFor(scope, task, context, true),
                Boolean(deps.project.trim()),
              );
            } catch (error) {
              if (!(error instanceof MissingDelegationTools)) throw error;
              const { task, missingTools, ambiguousTools } = error;
              if (ambiguousTools.length) return JSON.stringify({
                status: "not_delegated", taskId: task.id, role: task.role, missingTools, missingTool: missingTools[0], ambiguousTools,
                reason: "La operación coincide con varias herramientas del especialista. Especifica cuál debe usar antes de asignar la tarea.",
              });
              if (missingTools.includes("computer_snapshot")) {
                const receipt = await proposeVisual(scope, routed, task.id, context,
                  execution?.toolCallId ?? currentApprovalContext()?.toolCallId);
                if (receipt) return JSON.stringify(receipt);
              }
              return JSON.stringify({
                status: "not_delegated",
                taskId: task.id,
                role: task.role,
                missingTools,
                missingTool: missingTools[0],
                reason: missingTools.includes(apolloLookupTool)
                  ? "Scout requiere Apollo.io conectado a tu cuenta y el permiso de búsqueda de empresas en OpenDuet. No se realizó la consulta MCP."
                  : missingTools.includes(scoutPublicSearch)
                  ? "Scout requiere acceso a búsqueda pública con GPT-6.2 para comprobar la vigencia."
                  : task.role === "visual" && missingTools.includes("computer_tabs")
                  ? "El agente visual carece de acceso al inventario de pestañas. No se inició la tarea y el número de pestañas sigue sin comprobar."
                  : "La tarea no se asignó. El especialista carece de las herramientas requeridas. Informa del bloqueo y espera una nueva instrucción.",
              });
            }
            run = await store.create(
              scope,
              key,
              context.input.runId,
              routed,
              execution?.toolCallId,
              undefined,
              creativeMessage ? {messageId:creativeMessage,planDigest:creativePlanDigest(routed)} : undefined,
            );
          }
          return JSON.stringify(
            workflowProgressResult(await execute(scope, run.id, context)),
          );
        },
      },
      withPendingAvatarLookup({
        name: "resume_multi_agent_workflow",
        ref: "bot/resume_multi_agent_workflow",
        initiator: context.initiator,
        description:
          "Resume a persisted workflow in this conversation after its pending action completed or a model/policy became available. For a terminal provider failure, explicitly supply retryFailedTaskIds with only the failed task IDs after resolving the cause or requesting a bounded retry. Optionally supply resumeInstructions (1–4000 characters) to append auditable guidance to those failed specialists only; it preserves the original objective, cost limits, tool grants, approvals and history. This guidance is not supported by the external researcher. An input-budget failure is not a temporary quota issue: do not retry it until the input has been repaired or compacted and verified to fit. Keep the same workflow: completed tasks and saved tool results are never repeated. Cancelled, evaluated, step-exhausted tasks and uncertain/executing/approval-waiting actions cannot be retried this way. Omit retryFailedTaskIds and resumeInstructions for normal waiting-workflow resume.",
        parameters: resumeReference,
        execute: async (args) => {
          const ref = resumeReference.parse(args);
          if (ref.normalizeSavedVideo) {
            const request = latestUserText(context.input.messages);
            if (context.initiator.kind !== "person" || savedVideoAdjustment(readTaskBrief(request) ?? request) !== ref.workflowId)
              throw new WorkflowUnavailable("La revisión del MP4 debe solicitarse en su conversación original.");
            const outcome = await reviewSavedMotionVideo(store, scope, ref.workflowId, context.signal);
            return JSON.stringify({ id: ref.workflowId, status: "completed", tasks: [],
              delivery: { phase: "completed", text: outcome.text } });
          }
          if (ref.retryNarrationCredits !== undefined) {
            if (context.initiator.kind !== "person")
              throw new WorkflowUnavailable("La recuperación de la locución requiere una solicitud de la persona.");
            const lease = randomUUID();
            if (!(await store.acquire(scope, ref.workflowId, lease)))
              throw new WorkflowUnavailable("El flujo todavía está ocupado.");
            try {
              const run = await store.update(scope, ref.workflowId, doc => {
                if (!prepareRejectedReelNarration(doc, ref.retryNarrationCredits!))
                  throw new WorkflowUnavailable("Falta el rechazo verificable o la cotización exacta para reintentar la locución.");
              }, lease);
              return JSON.stringify(workflowProgressResult(run));
            } finally { await store.release(scope, ref.workflowId, lease); }
          }
          if (deps.plugins && context.initiator.kind === "person" && !ref.retryFailedTaskIds?.length)
            await reconcileAvatarSubmission(deps.database, store, scope, ref.workflowId);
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
      }, choice => findPendingAvatar(deps.database, scope, choice),
      context.initiator.kind==="person" ? id=>reviewDeliveredAvatar(store,scope,id,async(source,task,publishRevision,signal)=>{
        const image=await sentImage(deps.database,{actorId:scope.ownerId,threadId:scope.threadId},source.attachmentId);
        return requestingAgent.run("animador",()=>verifyAvatar({...specialistModel(task),scope,workflow:id,source:source.source,
          reference:Buffer.from(image.bytes),seconds:10,publishRevision,call:callForRole(call, "animador"),signal}));
      },context.signal) : undefined),
      {
        name: "review_saved_task",
        ref: "bot/review_saved_task",
        initiator: context.initiator,
        description: "Review a saved specialist result in its original chat using only stored evidence. Never invokes the specialist or external sources. Use the original workflowId and taskId. Repeating the same review returns its stored verdict.",
        parameters: savedTaskReference,
        execute: async (args) => {
          const { workflowId, taskId } = savedTaskReference.parse(args);
          const updated = await engine.reevaluateSavedEvidence(scope, workflowId, taskId,
            createEvaluator(call, scope.ownerId, scope.botId),
            "Revisión solicitada desde la conversación original con la evidencia guardada.", context.signal);
          const task = taskIn(updated, taskId);
          return JSON.stringify({ role: task.role, workflowStatus: updated.status,
            taskStatus: task.status, verdict: task.verdict, outcome: task.outcome?.text });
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
                model: agentModelRef(agentModels.evaluator.model),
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
            createPendingClaimEvaluator(callForRole(call, "evaluator"), scope.ownerId, scope.botId),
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
    async approvedVisualReassignment(scope: Scope, args: unknown, context: RunContext, callId: string) {
      const { plan, taskId } = z.object({ plan: planSchema, taskId: z.string() }).parse(args);
      const receipt = await proposeVisual(scope, plan, taskId, context, callId);
      if (!receipt) throw new ApprovalRefusedError("El Agente Visual ya no dispone de la herramienta solicitada.");
      return receipt;
    },
    models: agentModels,
    skillAssignments: async (ownerId: string, botId = "openduet") => {
      const granted = (await deps.specialistSkillsFor?.(ownerId, botId)) ?? [];
      return {
        azure: ((await deps.azureSkillsFor?.(ownerId, botId)) ?? []).map(
          ({ slug, title }) => ({ slug, title }),
        ),
        ...Object.fromEntries(
          softwareSkillRoles.map((role) => [
            role,
            assignedSoftwareSkills(role, granted).map(({ slug, title }) => ({ slug, title })),
          ]),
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
      const granted = (await deps.specialistSkillsFor?.(ownerId, botId)) ?? [];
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
