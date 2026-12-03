import { expect, test } from "bun:test";
import { reopenRejectedAvatar } from "../src/openduet/multiagent/avatar-recovery";
import { avatarPlan, videoParams, videoTool } from "../src/openduet/multiagent/avatar-plan";
import { runAvatar } from "../src/openduet/multiagent/avatar-runner";
import { newWorkflow } from "../src/openduet/multiagent/store";

const objective = "Crea un video vertical de 10 segundos a 1080p de mi avatar. Saluda y regresa al segundo 3, parpadea y luego gira y regresa.";
const media = "d13fa74d-d837-4c64-8aaf-f77576d6064c";
const ref = "quote:example";
const rejected = "El servicio multimedia devolvió un error: Input validation error: Invalid arguments for tool generate_video: params: model: Invalid input: expected string, received undefined";
const scope = {ownerId:"person", botId:"openduet", threadId:"thread"};
const order = videoParams(10, media, objective);
const receipt = {id:"proof",status:"consumed",decision:"allow_once",args:{params:JSON.stringify({ref})},
  charge:{ref,credits:160,seconds:10,order},result:{content:rejected,error:rejected}};
function fixture() {
  const run = newWorkflow(scope,"source",avatarPlan(objective)!);
  run.status = "waiting";
  const task = run.tasks[0]!;
  task.status = "waiting";
  task.checkpoint = {input:[],steps:1,calls:[
    {id:"image",name:"avatar_reference",args:{},state:"completed",result:JSON.stringify({attachmentId:media,media})},
    {id:"quote",name:videoTool,args:{params:JSON.stringify({...order,get_cost:true})},state:"completed",
      result:"Cost preflight for seedance_2_5: 160 credits (160 exact). No job submitted.\nquote_ref quote:example: ..."},
    {id:"submit",name:videoTool,args:{params:{ref}},state:"uncertain"},
  ]};
  return {run,task};
}

test("only the exact pre-dispatch rejection opens a distinct approval and its original call is terminal", async () => {
  const {run,task} = fixture();
  expect(reopenRejectedAvatar(run,[receipt])).toBe(true);
  expect(reopenRejectedAvatar(run,[receipt])).toBe(false);
  const old = task.checkpoint!.calls.find(c => c.id === "submit")!;
  const next = task.checkpoint!.calls.find(c => c.id === "submit-corrected")!;
  expect([old.state,old.result,old.rejectedApprovalId]).toEqual(["completed",rejected,receipt.id]);
  expect([next.state,next.args]).toEqual(["waiting",{params:{ref}}]);
  const resume = () => runAvatar({workflowId:run.id,task,dependencies:[],signal:new AbortController().signal,
    checkpoint:async value=>{task.checkpoint=value;}}, {scope,plugins:undefined as never,database:undefined as never},
    async()=>{throw Error("unexpected model call");});
  await expect(resume()).rejects.toThrow("Approval required");
  next.state="uncertain";
  await expect(resume()).rejects.toThrow("recibo");
  expect(reopenRejectedAvatar(run,[receipt])).toBe(false);
  next.state="completed";
  next.result="Submitted 1 job.\n- "+media+'  "avatar"';
  const url="/api/multi-agent/"+run.id+"/avatar.mp4";
  task.checkpoint!.calls.push(
    {id:"result",name:"mcp__higgsfield__job_status",state:"completed",args:{jobId:media},result:"https://example.invalid"},
    {id:"verify",name:"avatar_verify_video",state:"completed",args:{jobId:media},
      result:JSON.stringify({url,seconds:10,fps:24,frames:240,observations:["gestos verificados"]})}
  );
  expect((await resume()).artifacts).toEqual([url]);
  expect(task.checkpoint!.calls.filter(c=>c.id==="submit-corrected")).toHaveLength(1);
});

test("a missing receipt, alternate order, success, duplicate receipt or ambiguous result never opens another submit", () => {
  for (const receipts of [[], [receipt,receipt], [{...receipt,status:"approved"}], [{...receipt,decision:"deny"}],
    [{...receipt,args:{params:{ref:"different"}}}], [{...receipt,charge:{...receipt.charge,credits:175}}],
    [{...receipt,result:{content:"Submitted 1 job",error:rejected}}], [{...receipt,result:{content:"timeout",error:"timeout"}}]]) {
    const {run} = fixture();
    expect(reopenRejectedAvatar(run,receipts)).toBe(false);
  }
  const {run,task} = fixture();
  task.checkpoint!.calls.at(-1)!.result = "Submitted 1 job.";
  expect(reopenRejectedAvatar(run,[receipt])).toBe(false);
});

test("a previously delivered terminal rejection still requires an independent corrected approval", () => {
  const {run,task} = fixture();
  const original = task.checkpoint!.calls.find(c => c.id === "submit")!;
  original.state = "completed";
  original.result = rejected;
  expect(reopenRejectedAvatar(run,[{...receipt,status:"completed"}])).toBe(true);
  expect(original.result).toBe(rejected);
  expect(task.checkpoint!.calls.at(-1)?.state).toBe("waiting");
});
