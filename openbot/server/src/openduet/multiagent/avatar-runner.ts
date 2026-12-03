import {setTimeout as delay} from "node:timers/promises";
import {receiptAssets} from "@openbot/shared/creative-media";
import type {HeadlessTool} from "@openbot/toolkit/headless-tools";
import {PERSON_INITIATOR} from "../../audit";
import type {Database} from "../../db/client";
import {imagesInTurn,privateConfirm,sentImage,uploadedImageId} from "../../plugins/private-animation-image";
import type {PluginStore} from "../../plugins/store";
import {WorkflowWaiting,specialistModel,type TaskState,type Outcome} from "./contracts";
import type {Scope} from "./store";
import type {AgentInput} from "./engine";
import type {ModelCall} from "./models";
import {avatarSeconds,chargeRefMatches,parseAvatarQuote,statusTool,timelineQuoteOrder,videoParams,videoTool} from "./avatar-plan";
import {portraitLimit} from "./portrait-plan";
import {checkPortraitDimensions} from "./portrait-audit";
import {verifyAvatar} from "./avatar-video";
import {avatarReviewRevision} from "./avatar-timeline";
import {creativeVideoSeconds,isCreativeVideoTask} from "./creative-image-plan";
import {pendingAvatarVerification} from "./avatar-continuation";

import {mediaCheckpoint} from "./media-checkpoint";
import {creativeImageAttachmentId, creativeImageAttachmentUrl} from "./creative-image-storage";
export type Services={database:Database;plugins:PluginStore;scope:Scope};
export function callProvider(s:Services,ref:string,args:Record<string,unknown>,extra:Pick<Parameters<PluginStore["callTool"]>[0],"avatarQuote"|"avatarCharge"|"imageWorkflowId">={}) {
  return s.plugins.callTool({ref,args,botId:s.scope.botId,actorId:s.scope.ownerId,mediaThreadId:s.scope.threadId,initiator:PERSON_INITIATOR,...extra}).then(result=>{
    if (result.isError) throw new Error("El servicio multimedia devolvió un error: "+result.text.slice(0,250));
    return result.text;
  });
}
export function pricedVideoTool(base:HeadlessTool,s:Services,task:TaskState):HeadlessTool {
  return {...base,execute:async(args)=>{
    const receipt=task.checkpoint?.calls.find(c=>c.id==="quote" && c.state==="completed" && c.name===videoTool);
    const seconds=isCreativeVideoTask(task) ? creativeVideoSeconds(task.objective) : avatarSeconds(task.objective);
    if (!seconds) throw Error("Falta el encargo original del video.");
    const quote=parseAvatarQuote(receipt?.result??"",seconds);
    if (!chargeRefMatches((args as {params?:unknown})?.params,quote.ref)) throw new Error("La autorización no coincide con la cotización guardada.");
    if (seconds === 10) {
      const order=timelineQuoteOrder(receipt?.args.params);
      return callProvider(s,"higgsfield/generate_video",{params:JSON.stringify({ref:quote.ref})},{avatarCharge:{...quote,order}});
    }
    return callProvider(s,"higgsfield/generate_video",{params:{ref:quote.ref}},{avatarCharge:quote});
  }};
}
export async function prepareAvatarReference(input:AgentInput,s:Services,
  {read,action}:ReturnType<typeof mediaCheckpoint>, require4K=false) {
  const attachment=JSON.parse(await read("image","avatar_reference",{},async()=>{
    const scope={actorId:s.scope.ownerId,threadId:s.scope.threadId};
    let attachmentId:string;
    if (input.task.dependsOn.includes("creative_image")) {
      if (!input.workflowId) throw new Error("Falta el trabajo que produjo la imagen.");
      attachmentId=creativeImageAttachmentId(s.scope,input.workflowId);
      const source=input.dependencies.find(d=>d.id==="creative_image");
      if (!source?.outcome.artifacts.includes(creativeImageAttachmentUrl(attachmentId)))
        throw new Error("El Artista todavía no entregó la imagen de este trabajo.");
    } else {
      const images=await imagesInTurn(s.database,scope);
      if(images.length!==1) throw new Error(images.length?"Hay varias imágenes. Indica cuál quieres animar.":"Necesito que adjuntes la imagen del avatar en este trabajo.");
      attachmentId=images[0]!.id;
    }
    const image=await sentImage(s.database,scope,attachmentId);
    if (require4K) checkPortraitDimensions(Buffer.from(image.bytes));
    const media=await uploadedImageId(s.database,s.scope.ownerId,s.scope.botId,s.scope.threadId,attachmentId,privateConfirm);
    return JSON.stringify({attachmentId,media});
  })) as {attachmentId:string;media?:string};

  let media=attachment.media;
  if(!media){
    if (!(await uploadedImageId(s.database,s.scope.ownerId,s.scope.botId,s.scope.threadId,attachment.attachmentId)))
      await action("upload","mcp__higgsfield__media_upload",{attachmentId:attachment.attachmentId});
    await action("confirm","mcp__higgsfield__media_confirm",{attachmentId:attachment.attachmentId});
    media=await uploadedImageId(s.database,s.scope.ownerId,s.scope.botId,s.scope.threadId,attachment.attachmentId,privateConfirm);
    if(!media) throw new Error("La imagen todavía no tiene confirmación privada.");
  }
  return {attachmentId:attachment.attachmentId,media};
}
export async function runAvatar(input:AgentInput,s:Services,model:ModelCall):Promise<Outcome>{
  const {workflowId,task,signal}=input;
  if (!workflowId) throw new Error("Falta el identificador del trabajo.");
  const workflow=workflowId;
  const config=specialistModel(task);
  const steps=mediaCheckpoint(input);
  const {read,action,finish,previous}=steps;
  if(previous) return previous;
  const generalVideo = isCreativeVideoTask(task);
  const seconds=generalVideo ? creativeVideoSeconds(task.objective) : avatarSeconds(task.objective);
  if (!seconds) throw Error("Falta el encargo original del avatar.");
  if (!generalVideo && seconds===10 && task.checkpoint?.calls.some(c=>c.id==="verify" && c.state==="pending")) {
    const saved=pendingAvatarVerification(task);
    if (!saved) throw Error("Los recibos guardados no identifican un video único para revisar.");
    if (task.dependsOn.includes("creative_image") && (saved.attachmentId!==creativeImageAttachmentId(s.scope,workflowId) ||
        !input.dependencies.some(d=>d.id==="creative_image" && d.outcome.artifacts.includes(creativeImageAttachmentUrl(saved.attachmentId)))))
      throw Error("No pude comprobar la imagen de referencia de este trabajo.");
    return verifyAndDeliver(saved.jobId,saved.source,saved.attachmentId,10);
  }
  const attachment=await prepareAvatarReference(input,s,steps,
    seconds===10 && /\b4\s*k\b|2160\s*[x×]\s*3840/i.test(task.objective));
  const {media}=attachment;
  const params={...videoParams(seconds,media,task.objective), get_cost:true};
  if (generalVideo) params.prompt = task.objective;
  const quoteArgs={params:seconds === 10 ? JSON.stringify(params) : params};
  const quote=parseAvatarQuote(await read("quote",videoTool,quoteArgs,()=>callProvider(s,"higgsfield/generate_video",quoteArgs,{avatarQuote:true})),seconds);
  const limit=portraitLimit(task.objective);
  if (limit !== undefined && quote.credits > limit) throw Error("La cotización de "+quote.credits+" créditos excede tu límite de "+limit+".");
  const submitId=task.checkpoint?.calls.some(c=>c.id==="submit" && c.rejectedApprovalId) ? "submit-corrected" : "submit";
  const paid=await action(submitId,videoTool,{params:{ref:quote.ref}});
  const jobs=receiptAssets(paid);
  const job=jobs.length===1?jobs[0]?.id:undefined;
  if(!job)throw new WorkflowWaiting("La respuesta no contiene un identificador de generación comprobable. Conservé el recibo para evitar otro cargo.");
  const url=await read("result",statusTool,{jobId:job},async()=>{
    const end=Date.now()+6*60000;
    while(Date.now()<end){
      signal.throwIfAborted();
      let raw:string|undefined;
      try {raw=await callProvider(s,"higgsfield/job_status",{jobId:job,sync:true});}
      catch(error){if(!/401|429|5\d\d|network|fetch|timeout|-32001|ECONN/i.test(String(error))) throw error;}
      const asset=raw?receiptAssets(raw).find(a=>a.id===job):undefined;
      if(asset?.failed) throw new Error("El servicio marcó la generación como fallida. Conservé el recibo del cargo.");
      if(asset?.url)return asset.url;
      await delay(4000,undefined,{signal});
    }
    throw new Error("El video sigue en preparación. El identificador guardado permite continuar sin otro cargo.");
  });
  return verifyAndDeliver(job,url,attachment.attachmentId,seconds);

  async function verifyAndDeliver(job:string,url:string,attachmentId:string,seconds:3|10) {
    const checked=JSON.parse(await read("verify","avatar_verify_video",{jobId:job},async()=>{
      const image=await sentImage(s.database,{actorId:s.scope.ownerId,threadId:s.scope.threadId},attachmentId);
      return JSON.stringify(await verifyAvatar({scope:s.scope,workflow,source:url,reference:Buffer.from(image.bytes),model:config.model,effort:config.effort,call:model,signal,seconds,creativeBrief:generalVideo ? task.objective : undefined}));
    },!generalVideo && seconds===10 ? avatarReviewRevision : undefined)) as Awaited<ReturnType<typeof verifyAvatar>>;
    const summary=generalVideo ? "Terminé la animación y comprobé la duración y el movimiento solicitado." : seconds === 3 ? "Verifiqué tres segundos exactos, la sonrisa y el saludo del avatar." : "Verifiqué los diez segundos a 1080p, el saludo, el parpadeo durante la pausa, ambos giros y la vuelta a la posición inicial.";
    return finish({text:summary+" [Ver video]("+checked.url+")",evidence:["Una generación aprobada: "+job,checked.frames+" fotogramas a 24 fps, MP4 decodificado.",...checked.observations],artifacts:[checked.url]});
  }
}
