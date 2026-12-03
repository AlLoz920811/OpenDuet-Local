import {expect,test} from "bun:test";
import {runAvatar} from "../src/openduet/multiagent/avatar-runner";
import {avatarPlan,videoTool} from "../src/openduet/multiagent/avatar-plan";
import type {Checkpoint,TaskState} from "../src/openduet/multiagent/contracts";
const objective="Crea un video de 3 segundos con el avatar sonriendo y saludando.";
const uuid="d13fa74d-d837-4c64-8aaf-f77576d6064c";
const scope={ownerId:"user",botId:"bot",threadId:"thread"};
function fixture(){
  const ck:Checkpoint={input:[],steps:0,calls:[
    {id:"image",name:"avatar_reference",state:"completed",args:{},result:JSON.stringify({attachmentId:uuid,media:uuid})},
    {id:"quote",name:videoTool,state:"completed",args:{},result:"Cost preflight for kling3_0_turbo: 4.5 credits (4.5 exact). No job submitted.\nquote_ref quote:example: ..."}
  ]};
  const task:TaskState={...avatarPlan(objective)!.tasks[0]!,status:"running",attempt:1,checkpoint:ck};
  // These histories must finish or pause solely from persisted evidence.
  const run=()=>runAvatar({workflowId:uuid,task,dependencies:[],signal:new AbortController().signal,checkpoint:async x=>{task.checkpoint=x;}},
    {database:undefined as never,plugins:undefined as never,scope},async()=>{throw new Error("unexpected model call");});
  return {task,run,ck};
}
test("dos reanudaciones esperan la misma cotización y una operación incierta no se repite",async()=>{
  const f=fixture();
  for(let attempt=0;attempt<2;attempt++) await expect(f.run()).rejects.toThrow("Approval required");
  const calls=f.task.checkpoint!.calls.filter(c=>c.id==="submit");
  expect(calls).toHaveLength(1);expect(calls[0]?.args).toEqual({params:{ref:"quote:example"}});
  calls[0]!.state="uncertain";
  await expect(f.run()).rejects.toThrow("recibo");
});
test("al reanudar un video verificado entrega el archivo sin volver a enviarlo",async()=>{
  const f=fixture();
  f.ck.calls.push({id:"submit",name:videoTool,state:"completed",args:{},result:'Submitted 1 job.\n- '+uuid+'  "avatar"'},
    {id:"result",name:"mcp__higgsfield__job_status",state:"completed",args:{},result:"https://example.invalid"},
    {id:"verify",name:"avatar_verify_video",state:"completed",args:{},result:JSON.stringify({url:"/api/multi-agent/"+uuid+"/avatar.mp4",seconds:3,fps:24,frames:72,observations:["0.375 s: sonrisa","1.5 s: mano hacia la izquierda"]})});
  const one=await f.run(); const two=await f.run();
  expect(one).toEqual(two);expect(one.artifacts[0]).toEndWith("/avatar.mp4");
});
