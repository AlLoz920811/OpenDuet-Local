import {expect,spyOn,test} from "bun:test";
import {createHash} from "node:crypto";
import {mkdtemp,mkdir,readFile,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname,join} from "node:path";
import type {RunAgentInput} from "@ag-ui/client";
import {BuiltInAgent} from "@copilotkit/runtime/v2";
import {frameTaskReply} from "@openbot/shared/task-brief";
import {EMPTY} from "rxjs";
import {z} from "zod";
import {buildAgents} from "../src/copilot";
import {avatarResumeRequest, currentAvatarTurn, deliveredAvatarTool, resolvePendingAvatar, selectPendingAvatar, withPendingAvatarLookup} from "../src/openduet/multiagent/avatar-continuation";
import {reviewDeliveredAvatar} from "../src/openduet/multiagent/avatar-delivery-review";
import {createMultiAgentRoutes} from "../src/openduet/multiagent/routes";
import {avatarPlan,missingAvatarModelRejection,statusTool,videoParams,videoTool} from "../src/openduet/multiagent/avatar-plan";
import {runAvatar} from "../src/openduet/multiagent/avatar-runner";
import {avatarReviewRevision} from "../src/openduet/multiagent/avatar-timeline";
import {validateFailedTaskRetry} from "../src/openduet/multiagent/engine";
import * as video from "../src/openduet/multiagent/avatar-video";
import * as images from "../src/plugins/private-animation-image";
import {resolvedWorkflowContinuation,workflowChatTools} from "../src/openduet/multiagent/chat-continuation";
import {newWorkflow,type WorkflowStore} from "../src/openduet/multiagent/store";
import { creativeImageAttachmentId, creativeImageAttachmentUrl } from "../src/openduet/multiagent/creative-image-storage";
import { creativeImagePlan } from "../src/openduet/multiagent/creative-image-plan";
import { creativePlanDigest } from "../src/openduet/multiagent/creative-permission";
import { creativeImageOrder } from "../src/openduet/multiagent/creative-image-order";
import { portraitTool } from "../src/openduet/multiagent/portrait-plan";

const ask="Crea un video vertical de 10 segundos en 1080p con este avatar. Que salude con la mano y regrese al inicio, permanezca quieto parpadeando, luego gire y vuelva a la postura original.";
const resume="Reanuda el trabajo pendiente del video de diez segundos de mi avatar, en este mismo chat. Conserva el PNG.";
const scope={ownerId:"dueño",botId:"bot",threadId:"hilo"};
const media=crypto.randomUUID();
function waiting() {
  const run=newWorkflow(scope,"run",avatarPlan(ask)!);
  const task=run.tasks[0]!;
  run.status="waiting";
  task.status="waiting";
  task.checkpoint={steps:0,input:[],calls:[
    {id:"image",name:"avatar_reference",args:{},state:"completed",result:JSON.stringify({attachmentId:crypto.randomUUID(),media})},
    {id:"quote",name:videoTool,args:{params:JSON.stringify({...videoParams(10,media,ask),get_cost:true})},state:"completed",
      result:"Cost preflight for seedance_2_5: 160 credits (160 exact). No job submitted.\nquote_ref quote:one: quote data"},
    {id:"submit",name:videoTool,args:{params:{ref:"quote:one"}},state:"waiting"},
  ]};
  return run;
}
const clip="https://d8j0ntlcm91z4.cloudfront.net/fixture.mp4";
function qaFailed(corrected=false) {
  const run=waiting();
  const task=run.tasks[0]!;
  const calls=task.checkpoint!.calls;
  const job=crypto.randomUUID();
  run.status="failed"; task.status="failed";
  task.reason="Especialista: Fallo de ejecución (Error, referencia abcdef1234).";
  const original=calls.at(-1)!;
  original.state="completed";
  const paid=corrected ? {...original,id:"submit-corrected"} : original;
  if (corrected) {
    original.rejectedApprovalId=crypto.randomUUID();
    original.result=missingAvatarModelRejection;
    calls.push(paid);
  }
  paid.resumedFromApprovalWait=true;
  paid.result='Submitted 1 job.\n- '+job+'  "video del avatar"';
  calls.push({id:"result",name:statusTool,state:"completed",args:{jobId:job},result:clip},
    {id:"verify",name:"avatar_verify_video",state:"pending",args:{jobId:job}});
  return run;
}
function generatedReference() {
  const brief="Genera una animación de un avatar indio en el mismo formato del que te compartí";
  const plan=creativeImagePlan(brief)!;
  const run=newWorkflow(scope,"run",plan,undefined,undefined,{messageId:"u1",planDigest:creativePlanDigest(plan)});
  const [artist,avatar]=run.tasks;
  const attachmentId=creativeImageAttachmentId(scope,run.id);
  const imageJob=crypto.randomUUID();
  const args=creativeImageOrder(brief,true);
  artist!.status="completed";
  artist!.verdict={accepted:true,feedback:"Aceptado"};
  artist!.outcome={text:"Imagen",evidence:[],artifacts:[creativeImageAttachmentUrl(attachmentId)]};
  artist!.checkpoint={input:[],steps:0,calls:[
    {id:"quote",name:portraitTool,state:"completed",args:{params:{...args,get_cost:true}},result:"Cost preflight for gpt_image_2_6: 3.25 credits (3.25 exact). No job submitted.\nquote_ref quote:image: original"},
    {id:"submit",name:portraitTool,state:"completed",resumedFromApprovalWait:true,args:{params:args},result:'Submitted 1 job.\n- '+imageJob+'  "imagen"'},
    {id:"result",name:statusTool,state:"completed",args:{jobId:imageJob},result:JSON.stringify({job_id:imageJob,status:"completed"})},
    {id:"attachment",name:"save_generated_image",state:"completed",args:{jobId:imageJob},result:JSON.stringify({attachmentId,width:2160,height:3840,sha256:"a".repeat(64)})}
  ]};
  const failed=qaFailed().tasks[0]!;
  run.status=avatar!.status="failed";avatar!.reason=failed.reason;avatar!.checkpoint=failed.checkpoint;
  const calls=avatar!.checkpoint!.calls;
  calls[0]!.result=JSON.stringify({attachmentId});
  calls.splice(1,0,{id:"confirm",name:"mcp__higgsfield__media_confirm",state:"completed",args:{attachmentId},result:JSON.stringify({media_id:media,confirmed:true})});
  calls.at(-1)!.verificationRevisions=[avatarReviewRevision-1];
  return run;
}
test("revisar el video creado a partir del Artista enlaza ambos recibos y nunca consulta ni reenvía al generador",async()=>{
  const run=generatedReference();
  const [artist,avatar]=run.tasks;
  const intent=avatarResumeRequest("Reanuda la verificación del video de mi avatar")!;
  expect(selectPendingAvatar([run],scope,intent)).toEqual({workflowId:run.id,retryVerification:true});
  for (const mutate of [
    (r:typeof run)=>{r.tasks[0]!.status="failed";},
    (r:typeof run)=>{r.tasks[0]!.outcome!.artifacts=[];},
    (r:typeof run)=>{r.tasks[0]!.checkpoint!.calls.at(-1)!.args.jobId=crypto.randomUUID();},
    (r:typeof run)=>{r.tasks[1]!.checkpoint!.calls[0]!.result=JSON.stringify({attachmentId:crypto.randomUUID()});},
    (r:typeof run)=>{r.tasks[1]!.checkpoint!.calls.at(-2)!.args.jobId=crypto.randomUUID();},
    (r:typeof run)=>{r.tasks[1]!.checkpoint!.calls.at(-1)!.verificationRevisions=[avatarReviewRevision];}
  ]) {
    const wrong=structuredClone(run);mutate(wrong);
    expect(selectPendingAvatar([wrong],scope,intent)).toBeUndefined();
  }
  const check=spyOn(video,"verifyAvatar").mockResolvedValue({url:video.avatarUrl(run.id),seconds:10,frames:240,fps:24,sha256:"b".repeat(64),observations:["Movimientos confirmados"]});
  const read=spyOn(images,"sentImage").mockResolvedValue({filename:"ref.png",mime:"image/png",bytes:Buffer.from("fixture")});
  let providerCalls=0;
  try {
    const original=structuredClone(avatar!.checkpoint!.calls.slice(0,-1));
    const outcome=await runAvatar({workflowId:run.id,task:avatar!,dependencies:[{id:artist!.id,outcome:artist!.outcome!}],
      signal:new AbortController().signal,checkpoint:async cp=>{avatar!.checkpoint=cp;}},
      {scope,database:{} as never,plugins:{callTool:async()=>{providerCalls++;throw Error("Otra llamada");}} as never},
      async()=>{throw Error("No se requiere generación");});
    expect(outcome.artifacts).toEqual([video.avatarUrl(run.id)]);
    expect(check.mock.calls[0]![0].source).toBe(clip);
    expect(read.mock.calls[0]![2]).toBe(creativeImageAttachmentId(scope,run.id));
    expect(avatar!.checkpoint!.calls.slice(0,-1)).toEqual(original);
    expect(providerCalls).toBe(0);
  } finally {check.mockRestore();read.mockRestore();}
});
const postDelivery="Revisa de nuevo el video de diez segundos de mi avatar. Comprueba en el archivo si el giro comienza después del segundo seis, corrige el montaje si hace falta y entrégame el enlace final. Usa solo el video ya generado.";
function delivered() {
  const run=qaFailed(true),task=run.tasks[0]!,link=video.avatarUrl(run.id);
  run.status=task.status="completed";
  delete task.reason;
  task.outcome={text:"Entrega original",evidence:["Recibo de revisión"],artifacts:[link]};
  task.verdict={accepted:true,feedback:"Aceptado"};
  const cp=task.checkpoint!;
  cp.final=JSON.stringify(task.outcome);
  Object.assign(cp.calls.at(-1)!,{state:"completed",verificationRevisions:[avatarReviewRevision-1],
    result:JSON.stringify({url:link,seconds:10,frames:240,fps:24,observations:["Revisión original"]})});
  return run;
}
function isolated(run:ReturnType<typeof delivered>) {
  let holder:string|undefined;
  const store:Pick<WorkflowStore,"get"|"acquire"|"renew"|"update"|"release">={
    get:async()=>structuredClone(run),
    acquire:async(_scope,_id,lease)=>{if(holder)return false;holder=lease;return true;},
    renew:async(_scope,_id,lease)=>holder===lease,
    release:async(_scope,_id,lease)=>{if(holder===lease)holder=undefined;},
    update:async(_scope,_id,change,lease)=>{expect(lease).toBe(holder);change(run);return structuredClone(run);},
  };
  return store as WorkflowStore;
}
test("una revisión postentrega exige petición explícita, pago y veredicto del único video solicitado en este chat",()=>{
  const run=delivered(), q=avatarResumeRequest(postDelivery)!;
  expect(q).toEqual({deliveredOnly:true});
  expect(selectPendingAvatar([run,waiting(),qaFailed()],scope,q)).toEqual({workflowId:run.id,deliveredOnly:true});
  expect(selectPendingAvatar([run],scope,avatarResumeRequest(resume)!)).toBeUndefined();
  for (const field of ["ownerId","threadId","botId"] as const)
    expect(selectPendingAvatar([run],{...scope,[field]:"ajeno"},q)).toBeUndefined();
  expect(selectPendingAvatar([run,delivered()],scope,q)).toHaveProperty("question");
  for (const phrase of ["Revisa de nuevo el video de tres segundos de mi avatar",postDelivery+" Pero genera otro nuevo."])
    expect(avatarResumeRequest(phrase)).toBeUndefined();
  run.tasks[0]!.verdict!.accepted=false;
  expect(selectPendingAvatar([run],scope,q)).toBeUndefined();
});
test("postentrega publica una sola versión verificada, preserva archivo e historial y entrega el enlace en chat sin herramientas de pago",async()=>{
  const run=delivered(),task=run.tasks[0]!,id=run.id,store=isolated(run),revision=avatarReviewRevision;
  const evidence=JSON.stringify([task.checkpoint,task.verdict,task.outcome]);
  const dir=await mkdtemp(join(tmpdir(),"openduet-postdelivery-"));
  const oldRoot=process.env.OPENDUET_BLENDER_WORKSPACE;
  process.env.OPENDUET_BLENDER_WORKSPACE=dir;
  try {
    const original=video.avatarPath(scope,id),candidate=video.avatarPath(scope,id,revision);
    await mkdir(dirname(original),{recursive:true});await writeFile(original,"entrega anterior");
    const api=createMultiAgentRoutes({store:{forOwner:async()=>run}} as never,async(c,next)=>{
      c.set("actor",{id:scope.ownerId} as never);await next();
    });
    const get=(ver?:number)=>api.request("/"+id+"/avatar.mp4"+(ver ? "?revision="+ver : ""));
    const url=video.avatarUrl(id,revision),bytes=Buffer.from("240 fotogramas verificados");
    const sha256=createHash("sha256").update(bytes).digest("hex");
    const staged=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();let calls=0;
    const onlyReview=()=>reviewDeliveredAvatar(store,scope,id,async(source,originalTask,r)=>{
      calls++;expect(source.source).toBe(clip);expect(originalTask.verdict!.accepted).toBe(true);expect(r).toBe(revision);
      await writeFile(candidate,bytes);
      staged.resolve();await release.promise;
      return {seconds:10,fps:24,frames:240,sha256,url,observations:["Giro a los seis segundos."]};
    });
    const name="resume_multi_agent_workflow";
    const base={name,ref:"bot/"+name,description:name,parameters:z.object({}),execute:async()=>{throw Error("La revisión no puede reabrir el flujo pagado");}};
    expect(deliveredAvatarTool([base],id)).toBeUndefined();
    const granted=withPendingAvatarLookup(base,async()=>({workflowId:id,deliveredOnly:true}),async fixed=>{expect(fixed).toBe(id);return onlyReview();});
    const path=workflowChatTools([deliveredAvatarTool([granted],id)!],id,undefined,false,true);
    expect(path.tools.map(t=>t.name)).toEqual([name]);
    await expect(path.tools[0]!.execute({workflowId:crypto.randomUUID()})).rejects.toThrow();
    const action=path.tools[0]!.execute({});await staged.promise;
    expect((await get(revision)).status).toBe(404);
    expect(await (await get()).text()).toBe("entrega anterior");
    expect(JSON.parse(await onlyReview()).status).toBe("waiting");release.resolve();
    const completed=await action;
    expect(JSON.parse(String(completed)).delivery.text).toContain(url);
    expect(run.tasks[0]!.avatarReviews?.at(-1)).toMatchObject({status:"completed",sha256});
    expect(await (await get()).text()).toBe(bytes.toString());
    expect(await (await get(revision)).text()).toBe(bytes.toString());
    expect(await (await get(revision-1)).text()).toBe("entrega anterior");
    expect((await get(revision+1)).status).toBe(404);
    expect(await readFile(original,"utf8")).toBe("entrega anterior");
    expect(JSON.parse(await onlyReview()).delivery.text).toContain(url);
    expect(JSON.stringify([task.checkpoint,task.verdict,task.outcome])).toBe(evidence);
    expect(calls).toBe(1);
  } finally {if(oldRoot===undefined) delete process.env.OPENDUET_BLENDER_WORKSPACE;else process.env.OPENDUET_BLENDER_WORKSPACE=oldRoot;
    await rm(dir,{recursive:true,force:true});}
});
test("un fallo postentrega guarda fase y referencia saneadas, mantiene la entrega aprobada y no reintenta la misma revisión",async()=>{
  const run=delivered(),store=isolated(run);let calls=0;
  const verify=async()=>{calls++;throw new video.AvatarReviewStageError("timeline",Error("https://private.invalid/?secret=private"));};
  await expect(reviewDeliveredAvatar(store,{...scope,ownerId:"diferente"},run.id,verify)).rejects.toThrow("entrega verificada");
  for(let i=0;i<2;i++)expect(JSON.parse(await reviewDeliveredAvatar(store,scope,run.id,verify)).status).toBe("failed");
  const review=run.tasks[0]!.avatarReviews!.at(-1)!;
  expect(calls).toBe(1);expect(run.status).toBe("completed");expect(run.tasks[0]!.verdict?.accepted).toBe(true);
  expect(review.diagnostic?.phase).toBe("timeline");expect(review.diagnostic?.reference).toMatch(/^[0-9a-f]{10}$/);
  expect(JSON.stringify([review,run.events])).not.toContain("private");
});
test("solo recupera QA después de un envío único aprobado, un resultado del mismo job y una revisión inconclusa",()=>{
  for (const corrected of [false,true]) {
    const run=qaFailed(corrected);
    expect(selectPendingAvatar([run],scope,{})).toEqual({workflowId:run.id,retryVerification:true});
  }
  type Run=ReturnType<typeof qaFailed>;
  const changes:Array<(run:Run)=>void>=[
    r=>{r.ownerId="otro";}, r=>{r.status="cancelled";}, r=>{r.tasks[0]!.checkpoint!.final="{}";},
    r=>{r.tasks[0]!.reason="La autorización ya no es válida.";},
    r=>{r.tasks[0]!.checkpoint!.calls.at(-1)!.verificationRevisions=[avatarReviewRevision];},
    r=>{r.tasks[0]!.objective="Crea un video de tres segundos del avatar sonriendo y saludando.";},
    r=>{r.tasks[0]!.checkpoint!.calls.at(-1)!.state="completed";},
    r=>{r.tasks[0]!.checkpoint!.calls.at(-1)!.args={jobId:crypto.randomUUID()};},
    r=>{r.tasks[0]!.checkpoint!.calls.at(-2)!.state="pending";},
    r=>{r.tasks[0]!.checkpoint!.calls.at(-2)!.result="https://another.example/video.mp4";},
    r=>{r.tasks[0]!.checkpoint!.calls[2]!.state="uncertain";},
    r=>{r.tasks[0]!.checkpoint!.calls[2]!.result='Submitted 1 job.\n- '+crypto.randomUUID()+'  "otro"';},
    r=>{r.tasks[0]!.checkpoint!.calls[3]!.result='{"status":"failed","job_id":"'+crypto.randomUUID()+'"}';},
    r=>{r.tasks[0]!.checkpoint!.calls[3]!.resumedFromApprovalWait=false;},
    r=>{const c=r.tasks[0]!.checkpoint!.calls[3]!;c.result+='\n- '+crypto.randomUUID()+'  "otro"';},
  ];
  for (const change of changes) {
    const run=qaFailed(true);change(run);
    expect(selectPendingAvatar([run],scope,{})).toBeUndefined();
  }
  const review=avatarResumeRequest("Corrige la revisión del parpadeo del video de mi avatar")!;
  expect(review).toEqual({verificationOnly:true});
  expect(selectPendingAvatar([waiting()],scope,review)).toBeUndefined();
  const failed=qaFailed();
  expect(selectPendingAvatar([waiting(),failed],scope,review)).toEqual({workflowId:failed.id,retryVerification:true});
  expect(avatarResumeRequest("¿Falló la verificación del video de mi avatar?")).toBeUndefined();
});
test("una calibración nueva o una revisión histórica sin versión admite una revisión explícita; una versión ya intentada no se repite",async()=>{
  const run=qaFailed(true), task=run.tasks[0]!;
  const versions=()=>task.checkpoint!.calls.at(-1)!.verificationRevisions;
  const choose=()=>selectPendingAvatar([run],scope,avatarResumeRequest("Reanuda el video de diez segundos de mi avatar.")!);
  const recover={workflowId:run.id,retryVerification:true};
  const previous=avatarReviewRevision-1;
  for (let i=0;i<4;i++)
    run.events.push({at:run.updatedAt,taskId:"avatar",type:"task.retry_requested",detail:task.reason});
  expect(versions()).toBeUndefined();
  expect(choose()).toEqual(recover);
  task.checkpoint!.calls.at(-1)!.verificationRevisions=[previous];
  expect(choose()).toEqual(recover);
  const callsBefore=structuredClone(task.checkpoint!.calls.slice(0,-1));
  const check=spyOn(video,"verifyAvatar").mockImplementation(async()=>{
    expect(versions()).toEqual([previous,avatarReviewRevision]);
    throw Error("Fallo aislado de la revisión del mismo MP4");
  });
  const image=spyOn(images,"sentImage").mockResolvedValue({filename:"avatar.png",mime:"image/png",bytes:Buffer.from("fixture")});
  try {
    await expect(runAvatar({workflowId:run.id,task,dependencies:[],signal:new AbortController().signal,
      checkpoint:async cp=>{task.checkpoint=cp;}},{scope,database:{} as never,plugins:{
        callTool:async()=>{throw Error("Se intentó consultar otra vez al proveedor de generación");},
      } as never},async()=>{throw Error("No se necesita modelo para seleccionar el mismo trabajo");})).rejects.toThrow("Fallo aislado");
    expect(check).toHaveBeenCalledTimes(1);
    expect(task.checkpoint!.calls.slice(0,-1)).toEqual(callsBefore);
    expect(task.checkpoint!.calls.at(-1)!.state).toBe("pending");
    task.reason="Especialista: Fallo de ejecución (Error, referencia 1234abcdef).";
    expect(choose()).toBeUndefined();
    expect(()=>validateFailedTaskRetry(run,["avatar"])).toThrow("versión activa");
    task.checkpoint!.calls.at(-1)!.verificationRevisions=[avatarReviewRevision+1];
    expect(choose()).toBeUndefined();
  } finally {image.mockRestore();check.mockRestore();}
});
test("la coordinación permite un único reintento del verificador, conserva las operaciones pagadas y devuelve el enlace",async()=>{
  const run=qaFailed(true), task=run.tasks[0]!;
  const sent:unknown[]=[];
  const link="/api/multi-agent/"+run.id+"/avatar.mp4";
  const check=spyOn(video,"verifyAvatar").mockResolvedValue({url:link,seconds:10,frames:240,fps:24,sha256:"0".repeat(64),observations:["parpadeo comprobado"]});
  const image=spyOn(images,"sentImage").mockResolvedValue({filename:"avatar.png",mime:"image/png",bytes:Buffer.from("fixture")});
  try {
    const resumeTool={
      name:"resume_multi_agent_workflow",ref:"bot/resume_multi_agent_workflow",description:"retomar",parameters:z.object({}),
      execute:async(args:unknown)=>{
        sent.push(args);
        const outcome=await runAvatar({workflowId:run.id,task,dependencies:[],signal:new AbortController().signal,
          checkpoint:async cp=>{task.checkpoint=cp;}},{scope,database:{} as never,plugins:{
            callTool:async()=>{throw Error("No se puede llamar al proveedor multimedia durante esta recuperación");},
          } as never},async()=>{throw Error("No se requiere un segundo modelo para decidir el flujo");});
        return JSON.stringify({id:run.id,status:"completed",tasks:[],text:outcome.text});
      },
    };
    const write={...resumeTool,name:"perform_workflow_action",ref:"bot/perform_workflow_action"};
    const path=workflowChatTools([resumeTool,write],run.id,undefined,false,"verify-avatar");
    expect(path.tools.map(t=>t.name)).toEqual(["resume_multi_agent_workflow"]);
    await expect(path.tools[0]!.execute({retryFailedTaskIds:["other"]})).rejects.toThrow();
    expect(await path.tools[0]!.execute({})).toContain(link);
    await expect(path.tools[0]!.execute({})).rejects.toThrow();
    expect(sent).toEqual([{workflowId:run.id,retryFailedTaskIds:["avatar"]}]);
    expect(check).toHaveBeenCalledTimes(1);
    expect(check.mock.calls[0]![0].source).toBe(clip);
    expect(task.checkpoint!.calls.at(-1)!.state).toBe("completed");
  } finally {image.mockRestore();check.mockRestore();}
});
test("una recuperación de QA que devuelve un bloqueo no puede pedir otro envío pagado ni reintentarse sola",async()=>{
  const run=qaFailed();
  const name="resume_multi_agent_workflow";
  let calls=0;
  const resumeTool={name,ref:"bot/"+name,description:name,parameters:z.object({}),execute:async()=>{
    calls++;
    return JSON.stringify({id:run.id,status:"waiting",tasks:[{id:"avatar",pendingAction:[{callId:"submit"}]}]});
  }};
  const path=workflowChatTools([resumeTool],run.id,undefined,false,"verify-avatar");
  await path.tools[0]!.execute({});
  expect(path.coordination.settled()).toBe(true);
  await expect(path.tools[0]!.execute({})).rejects.toThrow();
  expect(calls).toBe(1);
});
test("una petición de reanudación se distingue de otro video y de una orden de creación",()=>{
  expect(avatarResumeRequest(resume)).toEqual({});
  expect(avatarResumeRequest("Por favor, retoma el video del avatar")).toEqual({});
  expect(avatarResumeRequest("Reanuda el video 2 de mi avatar")).toEqual({ordinal:2});
  for (const text of ["Crea otro video nuevo de 10 segundos de mi avatar","Reanuda el video de tres segundos de mi avatar",
    "Retoma el video de mi avatar de tres segundos","Retoma el video de mi avatar en el bosque",
    "Retoma el video pendiente de mi presentación", "Reanuda el video de mi avatar, pero genera otro nuevo",
    "¿Cómo puedo reanudar el video de mi avatar?", "Retoma el video de otro avatar"])
    expect(avatarResumeRequest(text)).toBeUndefined();
});
test("solo los recibos concordantes de imagen, cotización y envío de este dueño, bot e hilo son elegibles",()=>{
  const target=waiting();
  for (const field of ["ownerId","botId","threadId"] as const)
    expect(selectPendingAvatar([{...target,[field]:"otro"}],scope,{})).toBeUndefined();
  for (const field of ["image","quote","submit"]) {
    const incomplete=waiting();
    incomplete.tasks[0]!.checkpoint!.calls=incomplete.tasks[0]!.checkpoint!.calls.filter(c=>c.id!==field);
    expect(selectPendingAvatar([incomplete],scope,{})).toBeUndefined();
  }
  const wrongImage=waiting();
  wrongImage.tasks[0]!.checkpoint!.calls[0]!.result=JSON.stringify({attachmentId:crypto.randomUUID(),media:crypto.randomUUID()});
  const wrongReference=waiting();
  wrongReference.tasks[0]!.checkpoint!.calls[2]!.args={params:{ref:"quote:other"}};
  const generic=waiting(); generic.tasks[0]!.id="manual";
  expect(selectPendingAvatar([wrongImage,wrongReference,generic,{...target,status:"completed"}],scope,{})).toBeUndefined();
  expect(selectPendingAvatar([generic,wrongImage,target,wrongReference],scope,{})).toEqual({workflowId:target.id});
});
test("si dos videos coinciden pregunta en español y permite elegirlos en lenguaje natural",()=>{
  const old=waiting(), recent=waiting();
  old.createdAt="2026-01-01T02:00:00Z"; recent.createdAt="2026-01-02T02:00:00Z";
  const result=selectPendingAvatar([old,recent],scope,{});
  expect(result && "question" in result && result.question).toContain("¿Cuál quieres retomar?");
  expect(JSON.stringify(result)).not.toContain(old.id);
  if (!result || !("question" in result)) throw Error("Falta la aclaración");
  const chosen=avatarResumeRequest("Reanuda el video 2 de mi avatar",[{id:"menu",role:"assistant",content:result.question}])!;
  expect(selectPendingAvatar([old,recent],scope,chosen)).toEqual({workflowId:old.id});
  const newer=waiting(); newer.createdAt="2026-01-03T02:00:00Z";
  expect(selectPendingAvatar([old,recent,newer],scope,chosen)).toEqual({workflowId:old.id});
  expect(selectPendingAvatar([recent,newer],scope,chosen)).toHaveProperty("question");
  expect(selectPendingAvatar([],scope,{})).toBeUndefined();
  expect(selectPendingAvatar([old],scope,{ordinal:4})).toHaveProperty("question");
});
test("la capacidad concedida fija el flujo sin exponer IDs de otros trabajos ni autorizar reintentos",async()=>{
  const candidate=waiting();
  const name="resume_multi_agent_workflow";
  const sent:unknown[]=[];
  const base={name,ref:"bot/"+name,description:name,parameters:z.object({}),execute:async(args:unknown)=>{
    sent.push(args);return JSON.stringify({id:candidate.id,status:"completed",tasks:[]});
  }};
  expect(await resolvePendingAvatar([base],{})).toBeUndefined();
  const bound=withPendingAvatarLookup(base,async choice=>selectPendingAvatar([candidate],scope,choice));
  expect(await resolvePendingAvatar([bound],{})).toEqual({workflowId:candidate.id});
  const path=workflowChatTools([bound],candidate.id,undefined,false,true);
  await expect(path.tools[0]!.execute({workflowId:crypto.randomUUID()})).rejects.toThrow();
  await expect(path.tools[0]!.execute({retryFailedTaskIds:["avatar"]})).rejects.toThrow();
  await path.tools[0]!.execute({});
  await expect(path.tools[0]!.execute({})).rejects.toThrow();
  expect(sent).toEqual([{workflowId:candidate.id}]);
});
test("el turno acotado conserva directivas y recibos nuevos sin alterar el historial guardado",()=>{
  const history="Historial ajeno. ".repeat(5000);
  const frame=frameTaskReply(history,resume);
  const input={messages:[{id:"system",role:"system",content:"Seguir las aprobaciones."},
    {id:"old",role:"user",content:history},{id:"answer",role:"assistant",content:history},{id:"person",role:"user",content:frame},
    {id:"recent",role:"tool",toolCallId:"action",content:"Recibo actual."}]} as RunAgentInput;
  const trimmed=currentAvatarTurn(input);
  expect(trimmed.messages.map(m=>m.id)).toEqual(["system","person","recent"]);
  expect(trimmed.messages[1]!.content).toBe(resume);
  expect(JSON.stringify(trimmed)).not.toContain(history);
  expect(input.messages[3]!.content).toBe(frame);
});
test("la entrada normal del chat consulta los recibos y entrega un turno corto al modelo",async()=>{
  const name="resume_multi_agent_workflow";
  const run=waiting();
  let queries=0;
  const seen:RunAgentInput[]=[];
  const model=spyOn(BuiltInAgent.prototype,"run").mockImplementation(input=>{seen.push(input);return EMPTY;});
  try {
    const args: Parameters<typeof buildAgents>=[
      [{id:"openduet",name:"OpenDuet",type:"built_in",systemPrompt:"Ayuda al usuario."}],
      {provider:"openai",defaultModel:"local-test"},"local-test",
    ];
    args[10]=async()=>[withPendingAvatarLookup({
      name,ref:"bot/"+name,description:name,parameters:z.object({}),execute:async()=>{throw Error("No se envía ninguna orden");},
    },async choice=>{queries++;return selectPendingAvatar([run],scope,choice);})];
    const chat=(await buildAgents(...args)).openduet!.clone();
    const other="Contexto largo del otro encargo. ".repeat(7000);
    chat.setMessages([{id:"other",role:"user",content:other},{id:"old",role:"assistant",content:other},
      {id:"current",role:"user",content:frameTaskReply(other,resume)}]);
    await chat.runAgent({runId:"test-avatar-continuation"});
    expect(queries).toBe(1);
    expect(seen.map(input=>input.messages.filter(m=>m.role==="user").map(m=>m.content))).toEqual([[resume]]);
    expect(JSON.stringify(seen)).not.toContain("Contexto largo del otro encargo.");
  } finally {model.mockRestore();}
});
test("una aprobación resuelta conserva la llamada y su recibo y solo vincula un envío coincidente de avatar",()=>{
  const workflowId=crypto.randomUUID();
  const snapshot=(taskId:string,callId:string,receiptId=workflowId)=>{
    const payload=JSON.stringify({workflowId:receiptId,taskId,completed:true,next:"resume_multi_agent_workflow"});
    return {messages:[{id:"other",role:"user",content:"petición vieja"},{id:"user",role:"user",content:resume},
      {id:"invocation",role:"assistant",toolCalls:[{id:"card",type:"function",function:{name:"perform_workflow_action",arguments:JSON.stringify({workflowId,taskId,callId})}}]},
      {id:"result",role:"tool",toolCallId:"card",content:payload}],
      resume:[{interruptId:"card",status:"resolved",payload}]} as RunAgentInput;
  };
  for (const callId of ["submit","submit-corrected"]) {
    const input=snapshot("avatar",callId);
    expect(resolvedWorkflowContinuation(input)).toEqual({workflowId,avatarSubmit:true});
    const trimmed=currentAvatarTurn(input);
    expect(trimmed.messages.map(m=>m.id)).toEqual(["user","invocation","result"]);
    expect(trimmed.messages.at(-1)).toEqual(input.messages.at(-1));
    expect(trimmed.resume).toBe(input.resume);
    const appended=currentAvatarTurn({...input,messages:[...input.messages,{id:"ok",role:"user",content:"Sí, una sola vez."}]});
    expect(appended.messages.map(m=>m.id)).toEqual(["invocation","result","ok"]);
  }
  expect(resolvedWorkflowContinuation(snapshot("avatar","upload"))?.avatarSubmit).toBe(false);
  expect(resolvedWorkflowContinuation(snapshot("other","submit"))?.avatarSubmit).toBe(false);
  expect(resolvedWorkflowContinuation(snapshot("avatar","submit",crypto.randomUUID()))).toBeUndefined();
  const input=snapshot("avatar","submit");
  expect(resolvedWorkflowContinuation({...input,messages:[...input.messages,input.messages[2]!]})).toBeUndefined();
  expect(resolvedWorkflowContinuation({...input,resume:[{...input.resume![0]!,status:"pending"}] as never})).toBeUndefined();
});
