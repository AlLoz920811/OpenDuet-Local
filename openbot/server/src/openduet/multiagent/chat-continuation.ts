import type { RunAgentInput } from "@ag-ui/client";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { pilotExecution } from "@openbot/shared/pilot-execution";
import { z } from "zod";

import type { Plan } from "./contracts";
import { directImageRequest } from "./creative-image-plan";
import { missingAvatarModelRejection } from "./avatar-plan";

const start = "run_multi_agent_workflow";
const resume = "resume_multi_agent_workflow";
const perform = "perform_workflow_action";
const action = z.object({workflowId:z.string().uuid(), taskId:z.string(), callId:z.string()});
const completedAction = action.pick({workflowId:true,taskId:true}).extend({completed:z.literal(true), next:z.literal(resume)});
const progress = z.object({id:z.string().uuid(),status:z.string(),delivery:z.object({phase:z.enum(["completed","failed"]),text:z.string().min(1)}).optional(),tasks:z.array(z.object({
  id:z.string(),pendingAction:z.array(z.object({callId:z.string()})).optional(),
}))});

function decoded(value: unknown) {
  for (let i=0; typeof value==="string" && i<3; i++) {
    try { value=JSON.parse(value); } catch {return undefined;}
  }
  return value;
}

export function stoppedReassignment(input: RunAgentInput, declined: string) {
  const item = input.resume?.at(-1);
  if (item?.status !== "resolved" || typeof item.payload !== "string") return;
  const original = input.messages.flatMap(m => m.role === "assistant" ? m.toolCalls ?? [] : [])
    .find(c => c.id === item.interruptId && c.function.name === start);
  if (!original) return;
  if (item.payload === declined) return "Respeté tu decisión. La tarea quedó sin reasignar.";
  if (item.payload.startsWith("Not done:")) return "No pude completar la reasignación. El permiso o las herramientas disponibles cambiaron.";
}

export function resolvedWorkflowContinuation(input: RunAgentInput) {
  const item=input.resume?.at(-1);
  if (item?.status!=="resolved") return;
  const matching=input.messages.flatMap(m=>m.role==="assistant" ? m.toolCalls ?? [] : [])
    .filter(call=>call.id===item.interruptId);
  if (matching.length !== 1) return;
  const invocation=matching[0]!;
  if (invocation?.function.name === start) {
    const receipt = z.object({ reassigned: z.literal("visual"), workflowId: z.string().uuid(), taskId: z.string() })
      .safeParse(decoded(item.payload));
    if (receipt.success) return {workflowId:receipt.data.workflowId,avatarSubmit:false};
    return;
  }
  if (invocation?.function.name !== perform) return;
  const args=action.safeParse(decoded(invocation?.function.arguments));
  // The scoped workflow reconciles the persisted rejection before it can offer another action.
  if (args.success && args.data.taskId === "avatar" && args.data.callId === "submit" &&
      item.payload === missingAvatarModelRejection) return {workflowId:args.data.workflowId,avatarSubmit:true};
  const receipt=completedAction.safeParse(decoded(item.payload));
  if (args.success && receipt.success && receipt.data.workflowId===args.data.workflowId && receipt.data.taskId===args.data.taskId)
    return {workflowId:args.data.workflowId,avatarSubmit:args.data.taskId==="avatar" && ["submit","submit-corrected"].includes(args.data.callId)};
}

export function resolvedWorkflowAction(input: RunAgentInput) {
  return resolvedWorkflowContinuation(input)?.workflowId;
}

/** Only a receipt from an executed coordination tool can select the following step. */
export function workflowChatTools(available: readonly GrantedTool[], workflowId?: string, plan?: Plan, initialResume = false, bindResume: boolean | "verify-avatar" = false) {
  if (bindResume) z.string().uuid().parse(workflowId);
  let next: string | undefined=workflowId || initialResume ? resume : start;
  let expected: z.infer<typeof action> | undefined;
  let finalReply: string | undefined;
  const singleImage = !!plan && directImageRequest(plan.objective, plan);
  const singleMedia = singleImage || (plan?.tasks.length === 1 && !!plan.tasks[0]?.creativeMedia);
  const completedImageCalls = new Set<string>();
  const allowed=bindResume==="verify-avatar" ? [resume] : bindResume ? [resume,perform] : [start,resume,perform];
  const tools=available.filter(t=>allowed.includes(t.name) && t.ref==="bot/"+t.name)
    .map((tool): GrantedTool=>({...tool,
      ...(tool.name===start && plan ? {parameters:z.strictObject({}), description:"Inicia la tarea especializada con el objetivo indicado por la persona."} : {}),
      ...(tool.name===resume && bindResume ? {parameters:z.strictObject({}), description:"Retoma el video pendiente que identificó el chat y devuelve el siguiente paso."} : {}),
      execute:async (args,execution)=>{
      if (tool.name!==next) throw new Error("Esa operación no es el siguiente paso del flujo.");
      if (tool.name===resume) {
        if (bindResume) {
          z.strictObject({}).parse(args);
          args = bindResume==="verify-avatar" ? {workflowId,retryFailedTaskIds:["avatar"]} : {workflowId};
        }
        const requested=z.string().uuid().parse((args as {workflowId?:string})?.workflowId);
        if(workflowId && requested!==workflowId) throw new Error("El identificador debe corresponder al flujo en curso.");
        workflowId=requested;
      }
      if (tool.name===perform) {
        const parsed=action.parse(args);
        if (!expected || parsed.workflowId!==expected.workflowId || parsed.taskId!==expected.taskId || parsed.callId!==expected.callId)
          throw new Error("Usa la referencia de la acción pendiente que devolvió el flujo.");
      }
      // Claim this step before dispatch, including while an approval or network call is in flight.
      next=undefined;
      const raw=await tool.execute(tool.name===start && plan ? plan : args,execution);
      if (tool.name===perform) {
        const receipt=completedAction.safeParse(decoded(raw));
        if (receipt.success && receipt.data.workflowId===workflowId && receipt.data.taskId===expected?.taskId) {
          if (singleMedia && expected) completedImageCalls.add(expected.callId);
          next=resume;
        }
      } else {
        const result=progress.safeParse(decoded(raw));
        if (result.success && (!workflowId || workflowId===result.data.id)) {
          workflowId=result.data.id;
          if (result.data.delivery && (result.data.delivery.phase === "failed" || result.data.status === "completed")) {
            finalReply = result.data.delivery.text;
            pilotExecution.getStore()?.recordWorkflowResult?.(result.data.delivery.phase, finalReply);
          }
          if (!finalReply && result.data.status==="waiting" && bindResume!=="verify-avatar") {
            const task=result.data.tasks.find(t=>t.pendingAction?.length);
            const pending = task?.pendingAction?.[0];
            if (task && pending) {
              if (singleMedia && (!plan?.tasks.some(item => item.id === task.id ||
                  (singleImage && item.id === "creative_image" && task.id === "creative_media")) || completedImageCalls.has(pending.callId))) {
                finalReply = "El estado de la generación no coincide con el último paso confirmado. Detuve la solicitud para evitar repetirla.";
                pilotExecution.getStore()?.recordWorkflowResult?.("failed", finalReply);
                return raw;
              }
              expected={workflowId,taskId:task.id,callId:pending.callId};
              next=perform;
            }
          }
        }
      }
      return raw;
    }}));
  return {tools, coordination:{get name(){return next ?? "";}, settled:()=>!next, finalReply:()=>finalReply, exclusive:true,currentTurnOnly:!!bindResume,
    singleImage,
    // A single artist's next action is already bound by the server or its prior receipt.
    // Calling the same scoped tool keeps approval, replay and authorization checks in effect.
    get localCall() {
      if (!singleMedia) return;
      if (next === start) return { name: start, input: {} };
      if (next === perform && expected)
        return { name: perform, input: { ...expected } };
      if (next === resume && workflowId) return { name: resume, input: { workflowId } };
    },
  }};
}
