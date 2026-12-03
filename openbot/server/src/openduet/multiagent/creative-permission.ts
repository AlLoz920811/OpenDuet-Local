import {createHash} from "node:crypto";
import {isDeepStrictEqual} from "node:util";
import {readTaskFrame} from "@openbot/shared/task-brief";
import type {CreativeDispatch} from "../../approvals/creative-intent";
import {latestUserText} from "../../plugins/selection";
import {parseAvatarQuote, videoTool} from "./avatar-plan";
import {creativeImagePlan, creativeMessageHasImage} from "./creative-image-plan";
import {quotedCreativeImage} from "./creative-image-order";
import {portraitLimit, portraitQuote, portraitTool} from "./portrait-plan";
import type {Plan,TaskState,ToolCall,Workflow} from "./contracts";
import type {RunContext} from "./runtime";
import type {Scope} from "./store";

/** State, model outputs and rolling receipts are deliberately outside this immutable plan fingerprint. */
export function creativePlanDigest(plan:Plan) {
  const tasks=plan.tasks.map(t=>[t.id,t.role,t.objective,t.acceptance,t.dependsOn,t.requiredTools ?? [],t.checks ?? [],...(t.creativeMedia ? [t.creativeMedia] : [])]);
  return createHash("sha256").update(JSON.stringify([plan.objective,tasks])).digest("hex");
}

export function explicitCreativeMessage(scope:Scope,context:RunContext, proposed:Plan) {
  if (context.initiator.kind!=="person" || !["openduet","your-agent"].includes(scope.botId) ||
      context.input.threadId!==scope.threadId) return;
  const last=context.input.messages.findLast(m=>m.role==="user");
  if (!last?.id) return;
  const text=latestUserText([last]);
  const frame=readTaskFrame(text);
  const request=frame?.text ?? text;
  // Explicit requests to consult first, to defer spending, or to wait for confirmation stay interactive.
  const limits=request.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase()
    .replace(/\b(?:sin(?:\s+pedir)?|no\s+(?:pidas?|solicites?))\s+(?:mi\s+)?(?:aprobacion|confirmacion)/g,"");
  if (/\b(?:aprobacion|confirmacion previa|preguntame (?:primero|antes)|cotiza primero|primero cotiza|antes de (?:generar|crear)|no (?:gast\w*|gener\w*|envi\w*|use\w* creditos)|wait for (?:my )?approval|ask me (?:first|before))\b/u.test(limits)) return;
  const canonical=creativeImagePlan(request,{hasImage:creativeMessageHasImage(last.content)});
  return canonical && isDeepStrictEqual(canonical,proposed) ? frame?.inputId ?? last.id : undefined;
}

function storedQuote(task:TaskState) {
  const quote=task.checkpoint?.calls.find(c=>c.id==="quote" && c.state==="completed");
  if (!quote?.result) return;
  if (quote.name===portraitTool) return portraitQuote(quote.result, quotedCreativeImage(quote.args.params)?.model);
  if (quote.name===videoTool) {
    const model=/^Cost preflight for (\w+):/im.exec(quote.result)?.[1];
    return parseAvatarQuote(quote.result, model==="kling3_0_turbo" ? 3 : 10);
  }
}

export function requestedCreativeDispatch(run:Workflow,task:TaskState,call:ToolCall,automatic:boolean):CreativeDispatch|undefined {
  if (!run.creativeRequest || run.creativeRequest.planDigest!==creativePlanDigest(run) ||
      call.state!=="waiting" || !task.requiredTools?.includes(call.name)) return;
  const base={actorId:run.ownerId,botId:run.botId,threadId:run.threadId,automatic};
  const image=task.role==="artista" && ["creative_image","portrait_generate"].includes(task.id);
  const video=task.role==="animador" && ["avatar","creative_video"].includes(task.id);
  if (call.id==="submit" && ((image && call.name===portraitTool) || (video && call.name===videoTool))) {
    const quote=storedQuote(task);
    if (!quote) return;
    const prior=run.tasks.filter(t=>t.id!==task.id && t.checkpoint?.calls.some(c=>c.id==="submit" && c.state==="completed"));
    const spent=prior.reduce((credits,t)=>credits+(storedQuote(t)?.credits ?? Infinity),0);
    const limit=portraitLimit(run.objective);
    if (limit!==undefined && spent+quote.credits>limit)
      throw Error("La cotización acumulada supera el límite de créditos de esta solicitud.");
    return {...base,toolRef:image ? "higgsfield/generate_image" : "higgsfield/generate_video",operation:quote};
  }
  if (!(video || task.role==="animador" && task.id==="portrait_reference") ||
      !["upload","confirm"].includes(call.id) || call.name!=="mcp__higgsfield__media_"+call.id) return;
  const calls=task.checkpoint?.calls ?? [];
  const stored=calls.find(c=>c.id==="image" && c.name==="avatar_reference" && c.state==="completed");
  const raw=calls.find(c=>c.id==="attachment" && c.name==="portrait_attachment" && c.state==="completed");
  const id=stored?.result ? JSON.parse(stored.result).attachmentId : raw?.result;
  if (!id || !isDeepStrictEqual(call.args,{attachmentId:id})) return;
  return {...base,toolRef:"higgsfield/media_"+call.id,operation:{attachmentId:id}};
}
