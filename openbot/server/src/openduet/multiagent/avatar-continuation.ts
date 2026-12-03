import type { RunAgentInput } from "@ag-ui/client";
import { readTaskBrief } from "@openbot/shared/task-brief";
import { receiptAssets } from "@openbot/shared/creative-media";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../../db/client";
import { multiAgentRuns } from "../../db/schema";
import { avatarSeconds, chargeRefMatches, isAvatarTask, missingAvatarModelRejection, parseAvatarQuote, statusTool, timelineQuoteOrder, videoTool } from "./avatar-plan";
import { avatarCdn,avatarUrl } from "./avatar-video";
import type { TaskState, Workflow } from "./contracts";
import { validateFailedTaskRetry } from "./engine";
import { receiptObject } from "./receipt";
import type { Scope } from "./store";
import { creativeImageAttachmentId, creativeImageAttachmentUrl } from "./creative-image-storage";
import { savedCreativeImage } from "./creative-image-delivery";
import { creativePlanDigest } from "./creative-permission";

type Choice = { ordinal?: number; option?: string; verificationOnly?: true; deliveredOnly?:true };
type Answer = { workflowId: string; retryVerification?: true; deliveredOnly?:true } | { question: string } | undefined;
const reference = z.object({attachmentId: z.string().uuid(), media: z.string().uuid().optional()});
const lookup = Symbol("scoped avatar continuation");
const deliveredReview = Symbol("review an explicitly selected delivered avatar");
type Lookup = (choice: Choice) => Promise<Answer>;
type Review = (workflowId:string) => Promise<string>;

const chooseVideo = "Tengo varios videos pendientes con ese avatar. ¿Cuál quieres retomar?";
const chooseOnly = "Tengo un video pendiente con ese avatar. ¿Quieres retomarlo?";
const chooseDelivered = "¿Cuál de los videos entregados de tu avatar quieres revisar?";
export function avatarResumeRequest(text: string, history: RunAgentInput["messages"] = []): Choice | undefined {
  const normal = text.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();
  const subject = normal.replace(/^(?:por favor|ahora),\s*/, "").split(/[,;.!?\n]/, 1)[0]!;
  const delivered = /^(?:(?:ahora|por favor)\s+)*(?:revisa|verifica|comprueba)\s+(?:de nuevo|otra vez)\s+(?:el|ese|este)\s+(?:video|clip)\s+(.+)$/.exec(subject);
  const request = delivered ?? /^(?:(?:ahora|por favor)\s+)*(?:(?:reanuda|continua|retoma)\s+(?:(?:con\s+)?el\s+trabajo(?:\s+pendiente)?\s+del\s+|(?:con\s+)?(?:el|ese|este)\s+)|(?:corrige|reanuda|retoma)\s+la\s+(?:verificacion|revision)(?:\s+del\s+parpadeo)?\s+del\s+)(?:video|clip)\s+(.+)$/.exec(subject);
  if (!request || /\b(?:crea|genera|haz|anima|cambia|sustituye|reemplaza)\s+(?:(?:un|una|el|la)\s+)?(?:otr[oa]|nuev[oa])\b/.test(normal)) return;
  const subjectMatch = /^(?:(?:vertical|pendiente)\s+)*(?:(?:de\s+)?(?:diez|10)\s*(?:s|segundos?)\s+)?(?:(\d+)\s+)?(?:del|de mi|de este|de ese|con mi)\s+avatar(?:\s+de\s+(?:10|diez)\s*segundos?)?(?:\s+en\s+(?:este\s+(?:mismo\s+)?|el\s+mismo\s+)chat)?$/.exec(request[1]!);
  if (!subjectMatch) return;
  const purpose: Choice = delivered ? {deliveredOnly:true} : /\bla (?:revision|verificacion)\b/.test(subject) ? {verificationOnly:true} : {};
  if (!subjectMatch[1]) return purpose;
  const ordinal=Number(subjectMatch[1]);
  const menu=history.findLast(m=>m.role==="assistant" && typeof m.content==="string" &&
    (delivered ? m.content.startsWith(chooseDelivered+"\n") : m.content.startsWith(chooseVideo+"\n") || m.content.startsWith(chooseOnly+"\n")));
  const prefix=ordinal+". ";
  const label=typeof menu?.content==="string" ? menu.content.split("\n").find(line=>line.startsWith(prefix))?.slice(prefix.length) : undefined;
  return {...purpose,ordinal,...(label ? {option:label} : {})};
}

function savedVerification(task: TaskState, ref: string, deliveredId?:string) {
  const checkpoint=task.checkpoint;
  if (!checkpoint) return false;
  if (deliveredId ? !task.verdict?.accepted || !task.outcome?.artifacts.includes(avatarUrl(deliveredId)) :
    checkpoint.final || task.outcome || task.verdict) return false;
  const calls=checkpoint.calls;
  const verify=calls.at(-1);
  const result=calls.at(-2);
  if (new Set(calls.map(c=>c.id)).size!==calls.length ||
      calls.slice(0,-1).some(c=>c.state!=="completed") ||
      verify?.id!=="verify" || verify.name!=="avatar_verify_video" ||
      result?.id!=="result" || result.name!==statusTool || !result.result) return false;
  if (deliveredId) {
    const proof=receiptObject(verify);
    if (!proof || proof.url!==avatarUrl(deliveredId) || proof.seconds!==10 || proof.frames!==240 || proof.fps!==24) return false;
  } else if (verify.state!=="pending" || verify.result!==undefined) return false;
  const submissions=calls.filter(c=>c.name===videoTool && c.id!=="quote");
  const paid=submissions.at(-1);
  const original=submissions[0];
  if (!paid?.resumedFromApprovalWait || !paid.result || !chargeRefMatches(paid.args.params,ref)) return false;
  if (submissions.length===1 ? paid.id!=="submit" :
      submissions.length!==2 || paid.id!=="submit-corrected" || original?.id!=="submit" ||
      !z.string().uuid().safeParse(original.rejectedApprovalId).success || original.result!==missingAvatarModelRejection ||
      !chargeRefMatches(original.args.params,ref)) return false;
  const jobs=receiptAssets(paid.result);
  const job=jobs[0];
  if (jobs.length!==1 || !job?.id || job.failed || result.args.jobId!==job.id || verify.args.jobId!==job.id) return false;
  // The verified URL must be retrievable by the same allowlisted downloader that receives it.
  avatarCdn(result.result);
  return calls.indexOf(paid)<calls.indexOf(result);
}

function artistHandoff(run:Workflow,scope:Scope,avatar:TaskState,attachmentId:string) {
  const artist=run.tasks.find(t=>t.id==="creative_image" && t.role==="artista");
  if (run.tasks.length!==2 || !artist || artist.status!=="completed" || artist.dependsOn.length ||
      !artist.verdict?.accepted || avatar.dependsOn.length!==1 || avatar.dependsOn[0]!==artist.id ||
      !run.creativeRequest?.messageId || run.creativeRequest.planDigest!==creativePlanDigest(run) ||
      attachmentId!==creativeImageAttachmentId(scope,run.id) ||
      !artist.outcome?.artifacts.includes(creativeImageAttachmentUrl(attachmentId))) return false;
  const saved=savedCreativeImage(artist,attachmentId);
  return !!saved && saved.width===2160 && saved.height===3840;
}

/** A retry with a saved result enters the verifier directly, without invoking a media provider or preparing uploads. */
export function pendingAvatarVerification(task:TaskState) {
  const calls=task.checkpoint?.calls ?? [];
  const image=calls.find(c=>c.id==="image" && c.name==="avatar_reference");
  const quote=calls.find(c=>c.id==="quote" && c.name===videoTool && c.state==="completed");
  if (!image || !quote?.result) return;
  const attachment=reference.safeParse(receiptObject(image));
  const ref=parseAvatarQuote(quote.result,10).ref;
  if (!attachment.success || !savedVerification(task,ref)) return;
  const confirmed=calls.find(c=>c.id==="confirm" && c.name==="mcp__higgsfield__media_confirm" &&
    c.args.attachmentId===attachment.data.attachmentId);
  const media=attachment.data.media ?? (confirmed && receiptObject(confirmed)?.media_id);
  if (media!==timelineQuoteOrder(quote.args.params).medias[0].value) return;
  const result=calls.at(-2)!;
  return {attachmentId:attachment.data.attachmentId,source:result.result!,jobId:result.args.jobId as string};
}

function matches(run: Workflow, scope: Scope, delivered=false) {
  if (run.ownerId !== scope.ownerId || run.botId !== scope.botId || run.threadId !== scope.threadId ||
      !(delivered ? run.status==="completed" : ["waiting","failed"].includes(run.status))) return false;
  const task = run.tasks.find(t=>t.id==="avatar" && t.role==="animador");
  if (!task || !isAvatarTask(task) || avatarSeconds(task.objective)!==10 || task.status!==run.status) return false;
  const calls = task.checkpoint?.calls ?? [];
  const image = calls.find(c => c.id === "image" && c.name === "avatar_reference");
  const quote = calls.find(c => c.id === "quote" && c.name === videoTool && c.state === "completed");
  if (!image || !quote?.result) return false;
  const attachment = reference.safeParse(receiptObject(image));
  if (!attachment.success) return false;
  try {
    if (run.tasks.length!==1 && (run.status==="waiting" || !artistHandoff(run,scope,task,attachment.data.attachmentId))) return false;
    if (run.status==="failed") {
      if (!/^Especialista: Fallo de ejecución \(Error, referencia [0-9a-f]{10}\)\.$/.test(task.reason ?? "")) return false;
      validateFailedTaskRetry(run,["avatar"]);
      return !!pendingAvatarVerification(task);
    }
    const receipt = parseAvatarQuote(quote.result, 10);
    const order = timelineQuoteOrder(quote.args.params);
    const confirmed = calls.find(c => c.id === "confirm" && c.name === "mcp__higgsfield__media_confirm" &&
      c.args.attachmentId === attachment.data.attachmentId);
    const media = attachment.data.media ?? (confirmed && receiptObject(confirmed)?.media_id);
    if (media !== order.medias[0].value) return false;
    if (delivered) return savedVerification(task,receipt.ref,run.id);
    return calls.some(c => (c.id === "submit" || c.id === "submit-corrected") &&
      c.name === videoTool && chargeRefMatches(c.args.params, receipt.ref));
  } catch {
    // An incomplete quote is insufficient to disambiguate a person's instruction.
    return false;
  }
}

export function deliveredAvatarSource(run:Workflow,scope:Scope) {
  if (!matches(run,scope,true)) return;
  const calls=run.tasks.find(t=>t.id==="avatar")!.checkpoint!.calls;
  const image=calls.find(c=>c.id==="image")!;
  const previous=calls.find(c=>c.id==="verify")!;
  return {attachmentId:reference.parse(receiptObject(image)).attachmentId,
    source:calls.find(c=>c.id==="result")!.result!, originalRevisions:previous.verificationRevisions ?? []};
}

export function selectPendingAvatar(rows: Workflow[], scope: Scope, choice: Choice): Answer {
  const candidates = rows.filter(run => (!choice.verificationOnly || run.status==="failed") && matches(run, scope,choice.deliveredOnly))
    .sort((a,b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
  if (!candidates.length) return;
  const labels=candidates.map(run=>"Video iniciado el "+new Date(run.createdAt).toLocaleString("es-MX",{
    timeZone:"UTC",timeZoneName:"short",year:"numeric",month:"short",day:"numeric",hour:"2-digit",minute:"2-digit",second:"2-digit",fractionalSecondDigits:3,
  })+".");
  // The order may change before the person answers. Resolve the option they actually saw.
  const chosen=choice.ordinal === undefined ? candidates : candidates.filter((_,i)=>labels[i]===choice.option);
  if (chosen.length===1) {
    const run=chosen[0]!;
    return {workflowId:run.id,...(choice.deliveredOnly ? {deliveredOnly:true as const} : run.status==="failed" ? {retryVerification:true as const} : {})};
  }
  const options=labels.map((label,i)=>(i+1)+". "+label);
  const prompt = choice.deliveredOnly ? chooseDelivered : candidates.length === 1 ? chooseOnly : chooseVideo;
  return {question: prompt+"\n\n"+options.join("\n")+"\n\nPuedes decir «"+(choice.deliveredOnly ? "Revisa de nuevo" : "Reanuda")+" el video 1 de mi avatar»."};
}

export async function findPendingAvatar(db: Database, scope: Scope, choice: Choice) {
  const rows = await db.select({document: multiAgentRuns.document}).from(multiAgentRuns).where(and(
    eq(multiAgentRuns.ownerId, scope.ownerId), eq(multiAgentRuns.botId, scope.botId), eq(multiAgentRuns.threadId, scope.threadId),
    choice.deliveredOnly ? sql`${multiAgentRuns.document}->>'status' = 'completed'` : sql`${multiAgentRuns.document}->>'status' in ('waiting','failed')`,
    sql`${multiAgentRuns.document}->'tasks' @> '[{"role":"animador","id":"avatar"}]'::jsonb`,
  ));
  return selectPendingAvatar(rows.map(r => r.document), scope, choice);
}

// Only the already-granted resume tool carries this server capability. It is never a model tool schema.
export function withPendingAvatarLookup(tool: GrantedTool, find: Lookup, review?:Review) {
  return Object.assign(tool, {[lookup]: find,[deliveredReview]:review});
}
export function deliveredAvatarTool(tools:readonly GrantedTool[],id:string):GrantedTool | undefined {
  const tool=tools.find(t=>t.name==="resume_multi_agent_workflow" && t.ref==="bot/resume_multi_agent_workflow");
  const review=(tool as (GrantedTool & {[deliveredReview]?:Review}) | undefined)?.[deliveredReview];
  if (tool && review) return {...tool,description:"Revisa el montaje del video ya entregado.",execute:()=>review(id)};
}
export function resolvePendingAvatar(tools: readonly GrantedTool[], choice: Choice) {
  const tool = tools.find(t => t.name === "resume_multi_agent_workflow" && t.ref === "bot/resume_multi_agent_workflow");
  return (tool as (GrantedTool & { [lookup]?: Lookup }) | undefined)?.[lookup]?.(choice);
}

export function currentAvatarTurn(input: RunAgentInput): RunAgentInput {
  const latestUser = input.messages.findLastIndex(m => m.role === "user");
  if (latestUser < 0) return input;
  const interrupts = new Set(input.resume?.map(r => r.interruptId));
  const messages = input.messages.filter((m,i) => m.role === "system" || m.role === "developer" || i >= latestUser ||
      (m.role === "assistant" && m.toolCalls?.some(c => interrupts.has(c.id))) ||
      (m.role === "tool" && interrupts.has(m.toolCallId)))
    .map(m => m.role === "user" && typeof m.content === "string" ? {...m,content:readTaskBrief(m.content) ?? m.content} : m);
  return {...input,messages};
}
