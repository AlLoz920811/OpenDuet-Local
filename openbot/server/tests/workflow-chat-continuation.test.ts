import {expect,test} from "bun:test";
import {z} from "zod";
import type {RunAgentInput} from "@ag-ui/client";
import {resolvedWorkflowAction,stoppedReassignment,workflowChatTools} from "../src/openduet/multiagent/chat-continuation";
import {conversationScope} from "../src/agents/conversation-scope";
import {missingAvatarModelRejection} from "../src/openduet/multiagent/avatar-plan";
import {routeDelegation} from "../src/openduet/multiagent/delegation";
import {creativeImagePlan} from "../src/openduet/multiagent/creative-image-plan";

const workflowId=crypto.randomUUID();
const args={workflowId,taskId:"escena",callId:"call-1"};
const receipt={workflowId,taskId:"escena",completed:true,next:"resume_multi_agent_workflow"};
test("the planner can name the local render operation by its public short name",()=>{
  const plan=routeDelegation({objective:"Renderizar una escena",tasks:[{id:"render",role:"tecnico_render",
    objective:"Exportar la escena",requiredTools:["render_animation"],dependsOn:[],acceptance:["Entrega el recibo"]}]},"Delega el render");
  expect(plan.tasks[0]!.requiredTools).toEqual(["mcp__blender-local__render_animation"]);
  const omitted={...plan.tasks[0]!,objective:"Exporta con render_animation.",requiredTools:null};
  expect(routeDelegation({...plan,tasks:[omitted]},"Delega el render").tasks[0]!.requiredTools)
    .toEqual(["mcp__blender-local__render_animation"]);
  expect(routeDelegation({...plan,tasks:[{...omitted,objective:"Solo inspecciona, sin usar render_animation."}]},"Solo revisa").tasks[0]!.requiredTools)
    .toBeNull();
});
test("render dimensions do not turn an actual production order into a math-only chat",()=>{
  const scope=(content:string)=>conversationScope({messages:[{id:"u",role:"user",content}]} as RunAgentInput);
  expect(scope("Delega el cortometraje a mi equipo creativo en 640 × 360.")).toBeNull();
  expect(scope("Sin usar herramientas, calcula 640 × 360.")?.size).toBe(0);
});
test("one chat advances a waiting workflow and stops at its terminal receipt",async()=>{
  const outcomes=[
    {id:workflowId,status:"waiting",tasks:[{id:"escena",pendingAction:[{callId:"call-1"}]}]},
    receipt,{id:workflowId,status:"completed",tasks:[]},
  ];
  const names=["run_multi_agent_workflow","perform_workflow_action","resume_multi_agent_workflow"];
  const {tools,coordination}=workflowChatTools(names.map(name=>({name,ref:"bot/"+name,description:name,parameters:z.object({}),execute:async()=>JSON.stringify(outcomes.shift())})));
  expect(coordination.name).toBe(names[0]); await tools[0]!.execute({});
  expect(coordination.name).toBe(names[1]);
  await expect(tools[1]!.execute({...args,taskId:"otra"})).rejects.toThrow();
  await tools[1]!.execute(args);
  expect(coordination.name).toBe(names[2]); await tools[2]!.execute({workflowId});
  expect(coordination.settled()).toBe(true); await expect(tools[0]!.execute({})).rejects.toThrow();
});
test("a saved audit resumes once and exposes no action after its terminal receipt",async()=>{
  let finish!:()=>void;
  const pause=new Promise<void>(resolve=>{finish=resolve;});
  let dispatched=0;
  const names=["resume_multi_agent_workflow","perform_workflow_action"];
  const {tools,coordination}=workflowChatTools(names.map(name=>({name,ref:"bot/"+name,description:name,parameters:z.object({}),
    execute:async()=>{dispatched++;await pause;return JSON.stringify({id:workflowId,status:"completed",tasks:[]});}
  })),undefined,undefined,true);
  const first=tools[0]!.execute({workflowId,retryFailedTaskIds:["audit_vertical_avatar"]});
  await expect(tools[0]!.execute({workflowId})).rejects.toThrow();
  finish();await first;
  expect(coordination.settled()).toBe(true);
  await expect(tools[1]!.execute(args)).rejects.toThrow();
  expect(dispatched).toBe(1);
});

test("a single-image workflow never repeats a completed call or executes another task's reference", async () => {
  const plan = creativeImagePlan("Genera una imagen de un faro");
  const names = ["run_multi_agent_workflow", "perform_workflow_action", "resume_multi_agent_workflow"];
  for (const taskId of ["otro", "creative_image"]) {
    const pending = {id:workflowId, status:"waiting", tasks:[{id:taskId, pendingAction:[{callId:"submit"}]}]};
    const outcomes = [pending, {workflowId, taskId, completed:true, next:names[2]}, pending];
    const {tools,coordination} = workflowChatTools(names.map(name => ({
      name, ref:"bot/"+name, description:name, parameters:z.object({}),
      execute:async () => JSON.stringify(outcomes.shift()),
    })), undefined, plan);
    await tools[0]!.execute({});
    if (taskId === "creative_image") {
      await tools[1]!.execute({workflowId,taskId,callId:"submit"});
      await tools[2]!.execute({workflowId});
    }
    expect(coordination.localCall).toBeUndefined();
    expect(coordination.finalReply()).toContain("evitar repetirla");
    await expect(tools[1]!.execute({workflowId,taskId,callId:"submit"})).rejects.toThrow();
  }
});
test("resuming approval matches the completed workflow and call to the captured messages",()=>{
  const input={messages:[{role:"assistant",id:"msg",toolCalls:[{id:"approve",type:"function",function:{name:"perform_workflow_action",arguments:JSON.stringify(args)}}]}],
    resume:[{interruptId:"approve",status:"resolved",payload:JSON.stringify(receipt)}]} as RunAgentInput;
  expect(resolvedWorkflowAction(input)).toBe(workflowId);
  expect(resolvedWorkflowAction({...input,resume:[{...input.resume![0]!,payload:"Refused."}]})).toBeUndefined();
  expect(resolvedWorkflowAction({...input,messages:[]})).toBeUndefined();
});

test("a rejected video submission resumes its recorded workflow for reconciliation only", () => {
  const input = (taskId: string, callId: string, payload: string) => ({
    messages:[{role:"assistant", id:"msg", toolCalls:[{id:"approval", type:"function",
      function:{name:"perform_workflow_action", arguments:JSON.stringify({workflowId,taskId,callId})}}]}],
    resume:[{interruptId:"approval",status:"resolved",payload}],
  }) as RunAgentInput;
  expect(resolvedWorkflowAction(input("avatar","submit",missingAvatarModelRejection))).toBe(workflowId);
  expect(resolvedWorkflowAction(input("avatar","submit","timeout"))).toBeUndefined();
  expect(resolvedWorkflowAction(input("avatar","submit-corrected",missingAvatarModelRejection))).toBeUndefined();
  expect(resolvedWorkflowAction(input("another","submit",missingAvatarModelRejection))).toBeUndefined();
  expect(resolvedWorkflowAction({...input("avatar","submit",missingAvatarModelRejection),messages:[]})).toBeUndefined();
});

test("only a resolved reassignment can continue the original launch; a refusal ends it", () => {
  const input = {messages:[{role:"assistant",id:"msg",toolCalls:[{id:"approval",type:"function",
    function:{name:"run_multi_agent_workflow",arguments:"{}"}}]}],
    resume:[{interruptId:"approval",status:"resolved",payload:JSON.stringify({reassigned:"visual",workflowId,taskId:"step"})}]} as RunAgentInput;
  expect(resolvedWorkflowAction(input)).toBe(workflowId);
  const decline = {...input,resume:[{...input.resume![0]!,payload:"declined"}]};
  expect(resolvedWorkflowAction(decline)).toBeUndefined();
  expect(stoppedReassignment(decline,"declined")).toContain("sin reasignar");
  expect(resolvedWorkflowAction({...input,messages:[]})).toBeUndefined();
});

test("a missing tool ends planning without assigning a weaker task", async () => {
  const name = "run_multi_agent_workflow";
  const denial = {status: "not_delegated", role: "guionista", missingTools: ["computer_snapshot"]};
  let attempts = 0;
  const {tools, coordination} = workflowChatTools([{
    name, ref: "bot/" + name, description: name, parameters: z.object({}),
    execute: async () => { attempts++; return JSON.stringify(denial); },
  }]);
  expect(JSON.parse(await tools[0]!.execute({}))).toEqual(denial);
  expect(coordination.settled()).toBe(true);
  await expect(tools[0]!.execute({})).rejects.toThrow();
  expect(attempts).toBe(1);
});
