import {createHash,randomUUID} from "node:crypto";
import {AvatarReviewStageError,avatarUrl} from "./avatar-video";
import {avatarReviewRevision} from "./avatar-timeline";
import {deliveredAvatarSource} from "./avatar-continuation";
import {taskIn,type TaskState, type Workflow, WorkflowUnavailable} from "./contracts";
import type {Scope,WorkflowStore} from "./store";

type Review=NonNullable<TaskState["avatarReviews"]>[number];
type Source=NonNullable<ReturnType<typeof deliveredAvatarSource>>;
type Verify=(source:Source,task:TaskState,revision:number,signal:AbortSignal)=>Promise<{
  url:string;seconds:number;frames:number;fps:number;sha256:string;observations:string[];
}>;
const interrupted="La revisión se interrumpió. Conservé la entrega anterior.";
function diagnostic(error:unknown,phase:string) {
  const cause=error instanceof AvatarReviewStageError ? error.cause : error;
  const frame=cause instanceof Error ? cause.stack?.split("\n").slice(1).join("\n").match(/\b(avatar-(?:timeline|video|delivery-review)\.ts:\d+:\d+)\b/)?.[1] : undefined;
  return {phase:error instanceof AvatarReviewStageError ? error.phase : phase,
    reference:createHash("sha256").update(String(cause)).digest("hex").slice(0,10),...(frame ? {frame} : {})};
}
function reply(id:string,status:"completed"|"failed"|"waiting",text:string) {
  return JSON.stringify({id,status,tasks:[],...(status==="waiting" ? {message:text} : {delivery:{phase:status,text}})});
}
function published(id:string,revision?:number) {
  return "[Ver video]("+avatarUrl(id,revision)+")";
}
function savedReply(id:string,r:Review) {
  if (r.status==="running") return reply(id,"waiting","Ya estoy revisando este video. La entrega anterior sigue disponible.");
  if (r.status==="failed") return reply(id,"failed","La nueva revisión no confirmó todos los movimientos. Conservé la entrega anterior.");
  const onset=r.observations?.map(text=>/^Medí la postura frontal hasta el fotograma (\d+) y el inicio del giro en (\d+)\.$/.exec(text)).find(Boolean);
  const detail=onset ? " El giro comienza en el fotograma "+onset[2]+" ("+(Number(onset[2])/24).toFixed(2).replace(".",",")+" s)." : "";
  return reply(id,"completed","Revisé el montaje en 1080p y comprobé los diez segundos, el parpadeo y el inicio del giro a partir del segundo seis."+detail+" "+published(id,r.revision));
}

/** Revisits the accepted generation, never the generation workflow or its approvals. */
export async function reviewDeliveredAvatar(store:WorkflowStore, scope:Scope,id:string,verify:Verify,parent?:AbortSignal) {
  const revision=avatarReviewRevision;
  const lease=randomUUID();
  const readSource=(run:Workflow)=>{
    const source=deliveredAvatarSource(run,scope);
    if (!source) throw new WorkflowUnavailable("No encontré una entrega verificada con esos datos en este chat.");
    return source;
  };
  const initial=await store.get(scope,id);
  const input=readSource(initial);
  const last=taskIn(initial,"avatar").avatarReviews?.at(-1);
  if (last && last.revision>=revision && last.status!=="running") return savedReply(id,last);
  if (input.originalRevisions.some(v=>v>=revision)) return reply(id,"completed","Este video ya pasó la revisión vigente. "+published(id));
  if (!await store.acquire(scope,id,lease)) return reply(id,"waiting","Estoy atendiendo otra revisión de este mismo video.");
  const controller=new AbortController();
  const signal=parent ? AbortSignal.any([parent,controller.signal]) : controller.signal;
  const heartbeat=setInterval(()=>{void store.renew(scope,id,lease).then(ok=>{if(!ok)controller.abort();}).catch(()=>controller.abort());},15000);
  try {
    const current=await store.get(scope,id);
    const source=readSource(current);
    const old=taskIn(current,"avatar").avatarReviews?.at(-1);
    if (old && old.revision>=revision) {
      if (old.status!=="running" || old.revision>revision) return savedReply(id,old);
      // Acquiring the lease proves the previous owner stopped before attesting the file.
      await store.update(scope,id,run=>{
        const stale=taskIn(run,"avatar").avatarReviews!.at(-1)!;
        stale.status="failed";stale.finishedAt=new Date().toISOString();
        stale.diagnostic=diagnostic(new Error("Lease expired before publication"),"interrupted");
      },lease);
      return reply(id,"failed",interrupted);
    }
    signal.throwIfAborted();
    const started=await store.update(scope,id,run=>{
      const task=taskIn(run,"avatar");
      (task.avatarReviews??=[]).push({revision,status:"running",startedAt:new Date().toISOString()});
      run.events.push({type:"avatar.review_started",taskId:task.id,at:new Date().toISOString()});
    },lease);
    let checked:Awaited<ReturnType<Verify>>;
    let phase="prepare";
    try {
      checked=await verify(source,taskIn(started,"avatar"),revision,signal);
      phase="receipt";
      signal.throwIfAborted();
      if (checked.url!==avatarUrl(id,revision) || checked.frames!==240 || checked.seconds!==10 || checked.fps!==24 ||
          !/^[a-f0-9]{64}$/.test(checked.sha256) || !checked.observations.length) throw Error("Verificación incompleta.");
    } catch (error) {
      const failure=diagnostic(error,phase);
      const failed=await store.update(scope,id,run=>{
        const review=taskIn(run,"avatar").avatarReviews!.at(-1)!;
        review.status="failed";review.finishedAt=new Date().toISOString();review.diagnostic=failure;
        run.events.push({type:"avatar.review_failed",taskId:"avatar",at:review.finishedAt,detail:failure.phase+" · "+failure.reference});
      },lease);
      return savedReply(id,taskIn(failed,"avatar").avatarReviews!.at(-1)!);
    }
    // Only this commit makes the already-verified, versioned file visible through the route.
    const done=await store.update(scope,id,run=>{
      const review=taskIn(run,"avatar").avatarReviews!.at(-1)!;
      Object.assign(review,{status:"completed",finishedAt:new Date().toISOString(),sha256:checked.sha256,observations:checked.observations});
      run.events.push({type:"avatar.review_published",taskId:"avatar",at:review.finishedAt!});
    },lease);
    return savedReply(id,taskIn(done,"avatar").avatarReviews!.at(-1)!);
  } finally {clearInterval(heartbeat);await store.release(scope,id,lease);}
}
