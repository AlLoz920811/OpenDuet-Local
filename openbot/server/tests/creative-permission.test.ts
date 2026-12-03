import {describe,expect,test} from "bun:test";
import {frameTaskBrief,frameTaskInput} from "@openbot/shared/task-brief";
import {videoTool} from "../src/openduet/multiagent/avatar-plan";
import {creativeDispatch, matchesCreativeDispatch} from "../src/approvals/creative-intent";
import {creativeImagePlan} from "../src/openduet/multiagent/creative-image-plan";
import {creativePlanDigest, explicitCreativeMessage, requestedCreativeDispatch} from "../src/openduet/multiagent/creative-permission";
import {portraitTool} from "../src/openduet/multiagent/portrait-plan";
import {newWorkflow} from "../src/openduet/multiagent/store";
import type {RunContext} from "../src/openduet/multiagent/runtime";
import type {ToolCall} from "../src/openduet/multiagent/contracts";

const scope={ownerId:"u",botId:"openduet",threadId:"t"};
const request="Genera una animación de un avatar indio en el mismo formato del que te compartí";
const plan=creativeImagePlan(request)!;
const ctx:RunContext={initiator:{kind:"person"},input:{threadId:"t",runId:"r",messages:[{role:"user",id:"m",content:frameTaskBrief(request)}]}};
const ref="quote:one";
const text="Cost preflight for gpt_image_2_6: 3.25 credits (3.25 exact). No job submitted.\nquote_ref "+ref+": accepted";
const image={id:"submit",name:portraitTool,state:"waiting",args:{}} as ToolCall;
const expected={messageId:"m",planDigest:creativePlanDigest(plan)};

describe("one explicit chat order for exact specialist media",()=>{
  test("binds the person, source turn, scope and unmodified canonical plan",()=>{
    expect(explicitCreativeMessage(scope,ctx,plan)).toBe("m");
    const source=frameTaskInput(frameTaskBrief("Trabajo anterior"),{id:"accepted",text:request});
    expect(explicitCreativeMessage(scope,{...ctx,input:{...ctx.input,messages:[{role:"user",id:"retry",content:source}]}},plan)).toBe("accepted");
    expect(explicitCreativeMessage({...scope,threadId:"other"},ctx,plan)).toBeUndefined();
    expect(explicitCreativeMessage(scope,{...ctx,initiator:{kind:"service",id:"x"} as never},plan)).toBeUndefined();
    expect(explicitCreativeMessage(scope,ctx,{...plan,objective:request+" otra imagen"})).toBeUndefined();
    expect(explicitCreativeMessage(scope,ctx,{...plan,tasks:[plan.tasks[1]!]})).toBeUndefined();
    expect(explicitCreativeMessage(scope,{...ctx,input:{...ctx.input,messages:[{role:"user",id:"m",content:"Dime cuánto cuesta"}]}},plan)).toBeUndefined();
  });
  test("accounts for image credits before dispatching the video from the same order",()=>{
    const capped=creativeImagePlan(request+" con un máximo de 160 créditos")!;
    const run=newWorkflow(scope,"r",capped,undefined,undefined,{messageId:"m",planDigest:creativePlanDigest(capped)});
    const [art,animation]=run.tasks;
    art!.checkpoint={input:[],steps:1,calls:[
      {id:"quote",name:portraitTool,state:"completed",args:{},result:text},{...image,state:"completed",result:"job"}
    ]};
    const submit:ToolCall={id:"submit",name:videoTool,state:"waiting",args:{}};
    animation!.checkpoint={input:[],steps:1,calls:[
      {id:"quote",name:videoTool,state:"completed",args:{},result:"Cost preflight for seedance_2_5: 160 credits (160 exact). No job submitted.\nquote_ref quote:video: valid"},
      submit
    ]};
    expect(()=>requestedCreativeDispatch(run,animation!,submit,true)).toThrow("supera el límite");
  });
  test("gates only the bound single charge, and a different stage needs its own claim",()=>{
    const run=newWorkflow(scope,"r",plan,undefined,undefined,expected);
    const task=run.tasks[0]!;
    task.checkpoint={steps:1,input:[],calls:[{id:"quote",name:portraitTool,state:"completed",args:{},result:text},image]};
    const binding=requestedCreativeDispatch(run,task,image,true)!;
    expect(binding.toolRef).toBe("higgsfield/generate_image");
    const candidate={actorId:"u",botId:"openduet",threadId:"t",ref:binding.toolRef,avatarCharge:{ref,credits:3.25}};
    expect(matchesCreativeDispatch(candidate)).toBe(false);
    creativeDispatch.run(binding,()=>{
      expect(matchesCreativeDispatch(candidate)).toBe(true);
      expect(matchesCreativeDispatch({...candidate,actorId:"other"})).toBe(false);
      expect(matchesCreativeDispatch({...candidate,threadId:"other"})).toBe(false);
      expect(matchesCreativeDispatch({...candidate,avatarCharge:{ref,credits:10}})).toBe(false);
      expect(matchesCreativeDispatch({...candidate,ref:"higgsfield/generate_video"})).toBe(false);
    });
    expect(requestedCreativeDispatch(run,task,{...image,state:"uncertain"},true)).toBeUndefined();
    expect(requestedCreativeDispatch({...run,creativeRequest:undefined},task,image,true)).toBeUndefined();
    task.objective += " second paid request";
    expect(requestedCreativeDispatch(run,task,image,true)).toBeUndefined();
  });
  test("a private upload must equal the reference already recorded for this task",()=>{
    const run=newWorkflow(scope,"r",plan,undefined,undefined,expected);
    const task=run.tasks[1]!;
    const id="573e1163-bc15-4125-a3cf-e6527529c144";
    task.checkpoint={input:[],steps:1,calls:[{id:"image",name:"avatar_reference",args:{},state:"completed",result:JSON.stringify({attachmentId:id})}]};
    const upload:ToolCall={id:"upload",name:"mcp__higgsfield__media_upload",state:"waiting",args:{attachmentId:id}};
    expect(requestedCreativeDispatch(run,task,upload,true)?.operation).toEqual({attachmentId:id});
    expect(requestedCreativeDispatch(run,task,{...upload,args:{attachmentId:"different"}},true)).toBeUndefined();
  });
});
