import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { avatarPlan, chargeRefMatches, parseAvatarQuote, submitQuotedVideo, timelineQuoteOrder, videoParams, videoTool } from "../src/openduet/multiagent/avatar-plan";
import { checkAvatarFile, normalizeAvatar } from "../src/openduet/multiagent/avatar-video";
import { inspectTimeline, measureHeadTurn, repairTimeline, reviewBlinkInterval, timelineVerdict } from "../src/openduet/multiagent/avatar-timeline";
import { createVertexModelCall } from "../src/openduet/multiagent/vertex-model";
import { ModelBudget, modelBudgetPolicy } from "../../shared/model-budget";
import { runAvatar, pricedVideoTool } from "../src/openduet/multiagent/avatar-runner";
import { avatarChargeQuestion } from "@openbot/shared/avatar-charge";
import { media } from "../src/plugins/blender-export";
import type { TaskState } from "../src/openduet/multiagent/contracts";
const request="Crea un video vertical de 10 segundos en 1080p con este avatar 4K. Que salude con la mano y regrese a la posición inicial en 3 segundos, entre 4 y 6 segundos quieto parpadeando, después voltea a un lado y al otro y vuelve a la postura inicial.";
const uuid="d13fa74d-d837-4c64-8aaf-f77576d6064c";
const old="quote:old";
const receipt=(credits:number,ref:string)=>"Cost preflight for seedance_2_5: "+credits+" credits ("+credits+" exact). No job submitted.\nquote_ref "+ref+": ...";
const order=timelineQuoteOrder({...videoParams(10,uuid,request),get_cost:true});
test("el encargo español de diez segundos conserva el PNG y alcanza la tarjeta de precio antes de enviar",async()=>{
  const plan=avatarPlan(request)!;
  expect(plan.tasks.map(t=>t.role)).toEqual(["animador"]);
  expect(avatarPlan("Solo cotiza. "+request)).toBeUndefined();
  expect(avatarPlan(request.replace("vertical","horizontal"))).toBeUndefined();
  const task:TaskState={...plan.tasks[0]!,status:"running",attempt:1,checkpoint:{input:[],steps:0,calls:[
    {id:"image",name:"avatar_reference",args:{},state:"completed",result:JSON.stringify({attachmentId:uuid,media:uuid})}]}};
  const calls:any[]=[];
  const services={scope:{ownerId:"person",threadId:"thread",botId:"openduet"},database:undefined as never,plugins:{callTool:async(args:unknown)=>{calls.push(args); return {text:receipt(160,old),isError:false};}} as never};
  const run=()=>runAvatar({workflowId:uuid,task,dependencies:[],signal:new AbortController().signal,checkpoint:async next=>{task.checkpoint=next;}},services,async()=>{throw Error("No model expected")});
  await expect(run()).rejects.toThrow("Approval required");
  await expect(run()).rejects.toThrow("Approval required");
  expect(calls).toHaveLength(1);
  expect(timelineQuoteOrder(calls[0].args.params)).toEqual(order);
  const pending=task.checkpoint!.calls.find(c=>c.id==="submit")!;
  expect(pending.args).toEqual({params:{ref:old}});
  const priced=pricedVideoTool({} as never,services,task);
  await expect(priced.execute({params:{ref:old,model:"other"}})).rejects.toThrow("autorización");
  await priced.execute(pending.args);
  expect(calls).toHaveLength(2);
  const candidate=calls[1];
  expect(chargeRefMatches(candidate.args.params,old)).toBe(true);
  expect(candidate.avatarCharge.order).toEqual(order);
  expect(avatarChargeQuestion({toolRef:candidate.ref,target:{avatarCharge:candidate.avatarCharge}})).toContain("160 créditos");
  expect(()=>parseAvatarQuote(receipt(160,old),3)).toThrow();
  expect(task.checkpoint!.calls.filter(c=>c.name===videoTool && c.state==="waiting")).toHaveLength(1);
});
test("cada envío cotizado cumple el contrato real y solo un rechazo de caducidad permite renovar",async()=>{
  const expired='Invalid request: Quote "quote:old" is unknown or has expired (a quote is kept for 2 hours). Send the params themselves, or quote them again.';
  const approved={ref:old,credits:160,order};
  const submitted="Submitted 1 job.";
  for (const [first,credits,expected] of [
    [submitted,160,1], [expired,160,3], [expired,175,2], ["lost connection after dispatch",160,1],
    [expired+" Submitted 1 job.",160,1],
  ] as const) {
    const sent:Record<string,unknown>[]=[];
    const run=submitQuotedVideo(approved,async raw=>{
      expect(typeof raw).toBe("string");
      const p=JSON.parse(raw); sent.push(p);
      if (p.get_cost) return {isError:false,text:receipt(credits,"quote:fresh")};
      // The schema used by the real adapter rejects a ref-only payload before dispatch.
      expect(p).toEqual({model:"seedance_2_5",ref:sent.length===1?old:"quote:fresh"});
      const text=sent.length===1?first:submitted;
      return {isError:text!==submitted,text};
    });
    if(credits>approved.credits) await expect(run).rejects.toThrow("supera");
    else expect((await run).text).toBe(first===expired?submitted:first);
    expect(sent).toHaveLength(expected);
    if (expected>=2) expect(sent[1]).toEqual({...order,get_cost:true});
  }
  let attempts=0;
  await expect(submitQuotedVideo(approved,async () => {
    attempts++;
    throw new Error("unknown transport result");
  })).rejects.toThrow("unknown transport result");
  expect(attempts).toBe(1);
});
const evidence={sameAvatar:true,fullBody:true,bodyStillDuringPause:true,neutralByThree:true,sidesOpposite:true,finalMatchesStart:true,
  waveFrames:[12,24,42],blinkFrames:[102,104,106],turnStart:144,firstSide:162,oppositeSide:204,
  observations:["Gesto de saludo lateral","Mano regresa al costado","Los ojos vuelven a abrirse","Vuelve la mirada al frente"]};
test("rechaza una pausa sin parpadeo o poses sin evidencia temporal y distingue un adelanto corregible",()=>{
  expect(timelineVerdict(JSON.stringify(evidence)).earlyTurnFrame).toBeUndefined();
  expect(timelineVerdict(JSON.stringify({...evidence,turnStart:132})).earlyTurnFrame).toBe(132);
  for(const change of [{blinkFrames:[]},{blinkFrames:[96,96,100]},{blinkFrames:[96,98,144]},{blinkFrames:[96,120,143]},{waveFrames:[8,24,42]},{turnStart:130,blinkFrames:[133,135,137]},{sidesOpposite:false},{finalMatchesStart:false},{observations:Array(4).fill("Todo se ve bien")}])
    expect(()=>timelineVerdict(JSON.stringify({...evidence,...change}))).toThrow();
});
test("ante dos muestras abiertas lejanas solicita un solo examen ocular y conserva el mismo límite temporal",async()=>{
  const sparse=JSON.stringify({...evidence,blinkFrames:[96,105,113]});
  let reads=0;
  const eyes=(frames:number[])=>async()=>{reads++;return JSON.stringify({sameBlink:true,frames,observation:"Los párpados cerrados cubren el iris antes de abrirse de nuevo."});};
  expect((await reviewBlinkInterval(sparse,eyes([102,105,110]))).observations[0]).toContain("102, 105, 110");
  expect(reads).toBe(1);
  await expect(reviewBlinkInterval(sparse,eyes([96,105,113]))).rejects.toThrow("parpadeo continuo");
  expect(reads).toBe(2);
  expect((await reviewBlinkInterval(sparse,eyes([110,111,112]))).observations[0]).toContain("110, 111, 112");
  expect(reads).toBe(3);
  await reviewBlinkInterval(JSON.stringify(evidence),eyes([102,105,110]));
  expect(reads).toBe(3);
});
test("la lectura ocular independiente recupera una frontera observada y exige pruebas estrictas al revisar el montaje",async()=>{
  const emptyOverview=JSON.stringify({...evidence,blinkFrames:[],turnStart:134});
  const eyes=(frames:number[],sameBlink=true)=>async()=>JSON.stringify({frames,sameBlink,observation:"Veo los ojos abiertos, el cierre de ambos párpados y la reapertura."});
  const border=await reviewBlinkInterval(emptyOverview,eyes([95,105,114]),{allowRepair:true});
  expect(border.blinkToRepair).toEqual([95,105,114]);
  expect(border.earlyTurnFrame).toBe(134);
  for(const frames of [[],[93,95,103],[93,104,122],[110,101,114]]){
    await expect(reviewBlinkInterval(emptyOverview,eyes(frames),{allowRepair:true})).rejects.toThrow("mismo parpadeo");
  }
  await expect(reviewBlinkInterval(emptyOverview,eyes([95,105,114],false),{allowRepair:true})).rejects.toThrow("mismo parpadeo");
  const post=JSON.stringify(evidence);
  await expect(reviewBlinkInterval(post,eyes([95,105,114]),{confirmEyes:true})).rejects.toThrow("parpadeo continuo");
  await expect(reviewBlinkInterval(post,eyes([]),{confirmEyes:true})).rejects.toThrow("mismo parpadeo");
  expect((await reviewBlinkInterval(post,eyes([102,108,114]),{confirmEyes:true})).blinkToRepair).toBeUndefined();
  const overlap=JSON.stringify({...evidence,turnStart:127,blinkFrames:[]});
  await expect(reviewBlinkInterval(overlap,eyes([110,120,130]),{allowRepair:true})).rejects.toThrow("separar");
  const missingWave=JSON.stringify({...evidence,waveFrames:[],blinkFrames:[]});
  await expect(reviewBlinkInterval(missingWave,eyes([95,105,114]),{allowRepair:true})).rejects.toThrow("saludo");
});
test("un cierre prolongado solo es reparable con una meseta continua comprobada y la segunda lectura sigue siendo estricta",async()=>{
  const overview=JSON.stringify({...evidence,blinkFrames:[]});
  const read=(closedHold:number[]|null,sameBlink=true,frames=[100,112,127])=>async()=>JSON.stringify({
    sameBlink,frames,closedHold,observation:"Los párpados se mantienen cerrados en ambos ojos hasta que empiezan a abrirse."});
  const first=await reviewBlinkInterval(overview,read([104,123]),{allowRepair:true});
  expect(first.blinkToRepair).toEqual([100,112,127]);
  expect(first.closedHold).toEqual([104,123]);
  for(const inspect of [read(null),read([104,123],false),read([104,107]),read([104,117],true,[97,112,139])])
    await expect(reviewBlinkInterval(overview,inspect,{allowRepair:true})).rejects.toThrow("mismo parpadeo");
  await expect(reviewBlinkInterval(overview,read([104,123]),{confirmEyes:true})).rejects.toThrow();
  const final=await reviewBlinkInterval(overview,read([118,123],true,[115,119,127]),{confirmEyes:true});
  expect(final.blinkToRepair).toBeUndefined();
});
test("el giro se mide desde la postura frontal con ruido, parpadeo y una pausa ligeramente girada",()=>{
  const side=168, width=144,height=200, stride=width*height;
  const fixture=(offset:(f:number)=>number)=>{
    const pixels=Buffer.alloc((side-84+1)*stride);
    for(let f=84;f<=side;f++) {
      const shift=offset(f);
      for(let y=0;y<height;y++) for(let x=0;x<width;x++) {
        const u=x-shift, inFace=u>27 && u<117 && y>62 && y<156;
        const grain=((x*17+y*31+f*7)%3)-1;
        let color=24;
        if(inFace) color=72+((u*37+y*23+(u*y)%83)%130);
        if(f>=102 && f<=107 && inFace && y>=85 && y<=94) color=40;
        pixels[(f-84)*stride+y*width+x]=color+grain;
      }
    }
    return pixels;
  };
  const blink:[number,number,number]=[101,105,110];
  const normal=fixture(f=>Math.min(8,Math.max(0,f-143)));
  expect(measureHeadTurn(normal,blink,side).frame).toBe(144);
  const interrupted=fixture(f=>f<131?0:f<144?Math.min(f-130,3):Math.min(f-139,8));
  expect(measureHeadTurn(interrupted,blink,side).frame).toBe(131);
  const transient=fixture(f=>f===129?4:Math.min(8,Math.max(0,f-150)));
  expect(measureHeadTurn(transient,blink,side).frame).toBe(151);
  const unrelated=fixture(f=>f>=125 && f<=128?5:Math.min(8,Math.max(0,f-150)));
  expect(()=>measureHeadTurn(unrelated,blink,side)).toThrow("aislar un solo giro");
  expect(()=>measureHeadTurn(fixture(()=>0),blink,side)).toThrow("rasgos estables");
  expect(()=>measureHeadTurn(fixture(f=>Math.min(8,Math.max(0,f-107))),blink,side)).toThrow("postura frontal");
});
test.skipIf(!process.env.OPENDUET_BLENDER_FFMPEG)("el procesador corrige y decodifica 241→240 cuadros y el desfase sin otra generación",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"avatar-timing-test-"));
  const ffmpeg=process.env.OPENDUET_BLENDER_FFMPEG!;
  try{
    const src=join(dir,"source.mp4"), normal=join(dir,"normalized.mp4"), corrected=join(dir,"corrected.mp4");
    const markers=["drawbox=c=yellow:t=fill:enable=between(n\\,98\\,111)","drawbox=c=lime:t=fill:enable=between(n\\,134\\,140)","drawbox=c=red:t=fill:enable=eq(n\\,239)"];
    await media(ffmpeg,["-f","lavfi","-i","color=c=blue:size=1080x1920:rate=24","-vf",markers.join(","),"-frames:v","241","-c:v","libx264","-preset","ultrafast",src],30000);
    await normalizeAvatar(ffmpeg,src,normal,10);
    await repairTimeline(ffmpeg,normal,corrected,134,[95,105,114]);
    await checkAvatarFile(ffmpeg,corrected,10);
    const {out}=await media(ffmpeg,["-i",corrected,"-vf","scale=1:1","-pix_fmt","rgb24","-f","rawvideo","pipe:1"],20000);
    expect(out.length).toBe(240*3);
    const color=(n:number)=>[...out.subarray(n*3,n*3+3)].map(v=>v>160);
    const blue=[false,false,true],yellow=[true,true,false],green=[false,true,false];
    for (const n of [0,95,96,102,114,133,134,143,238]) expect(color(n)).toEqual(blue);
    expect(color(108)).toEqual(yellow);
    expect(color(145)).toEqual(green);
    expect(color(239)).toEqual([true,false,false]);
  } finally{await rm(dir,{recursive:true,force:true});}
},90000);
test.skipIf(!process.env.OPENDUET_BLENDER_FFMPEG)("al acortar un cierre prolongado se conservan el cierre gradual, la reapertura y el resto del plano",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"avatar-held-blink-test-"));
  const ffmpeg=process.env.OPENDUET_BLENDER_FFMPEG!;
  try {
    const source=join(dir,"source.mp4"),corrected=join(dir,"corrected.mp4");
    const marks=["drawbox=c=yellow:t=fill:enable=between(n\\,101\\,103)","drawbox=c=red:t=fill:enable=between(n\\,104\\,123)",
      "drawbox=c=lime:t=fill:enable=between(n\\,124\\,126)","drawbox=c=white:t=fill:enable=eq(n\\,148)"];
    await media(ffmpeg,["-f","lavfi","-i","color=c=blue:size=64x64:rate=24","-vf",marks.join(","),"-frames:v","240","-c:v","libx264",source],15000);
    await repairTimeline(ffmpeg,source,corrected,undefined,[100,112,127],[104,123]);
    const {out}=await media(ffmpeg,["-i",corrected,"-vf","scale=1:1","-pix_fmt","rgb24","-f","rawvideo","pipe:1"],15000);
    expect(out.length).toBe(240*3);
    const channels=(n:number)=>Array.from(out.subarray(n*3,n*3+3),v=>Number(v>160)).join("");
    expect([115,116,117,118,119,120,121,122,123,124,125,126,127].map(channels)).toEqual([
      "001","110","110","110","100","100","100","100","100","010","010","010","001"]);
    expect([0,100,128,147,148,149,239].map(channels)).toEqual(["001","001","001","001","111","001","001"]);
  } finally {await rm(dir,{recursive:true,force:true});}
});
test.skipIf(!process.env.OPENDUET_BLENDER_FFMPEG)("las planchas densas conservan las muestras y pasan el validador real del transporte",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"avatar-jpeg-test-"));
  const ffmpeg=process.env.OPENDUET_BLENDER_FFMPEG!;
  try {
    const still=join(dir,"ref.png"),src=join(dir,"noise.mp4");
    await media(ffmpeg,["-f","lavfi","-i","color=c=gray:size=184x248,noise=alls=100:allf=u","-frames:v","1",still],15000);
    await media(ffmpeg,["-loop","1","-framerate","24","-i",still,"-frames:v","240","-c:v","libx264","-crf","10","-preset","ultrafast",src],20000);
    const dense=await media(ffmpeg,["-i",src,"-vf","select=between(n\\,90\\,116),crop=iw*0.68:ih*0.46:(iw-ow)/2:0,scale=184:248:force_original_aspect_ratio=decrease,pad=184:248:(ow-iw)/2:(oh-ih)/2,tile=6x5","-frames:v","1","-c:v","mjpeg","-q:v","4","-f","image2pipe","pipe:1"],20000);
    expect(dense.out.toString("base64").length).toBeGreaterThan(200_000);
    const counts:number[]=[];
    let now=0;
    const budget=new ModelBudget({...modelBudgetPolicy("google",{}),inputTokens:100_000,tokensPerMinute:200_000},{now:()=>now,wait:async(ms)=>{now+=ms;}});
    const call=createVertexModelCall("local-testing",{budget,getAccessToken:async()=>"test-token",request:(async(_url,init)=>{
      const parts=JSON.parse(String(init?.body)).contents[0].parts as {text?:string;inlineData?:{data:string}}[];
      const sizes=parts.flatMap(p=>p.inlineData ? [p.inlineData.data.length] : []);
      expect(Math.max(...sizes)).toBeLessThanOrEqual(200_000);
      const headings=parts.flatMap(p=>p.text ?? "").join(" ");
      expect(headings).toContain("90, 91, 92, 93, 94, 95, 96");
      expect(headings).toContain("138, 139, 140, 141, 142, 143");
      counts.push(sizes.length);
      const sample=counts.length===1 ? evidence : {sameBlink:true,frames:[102,104,106],observation:"Los ojos se cierran y vuelven a abrirse."};
      return Response.json({candidates:[{finishReason:"STOP",content:{role:"model",parts:[{text:JSON.stringify(sample)}]}}]});
    }) as typeof fetch});
    await inspectTimeline(ffmpeg,src,still,{call,model:"gemini-4-neon",effort:"low",signal:AbortSignal.timeout(100000)},{confirmEyes:true});
    expect(counts).toEqual([6,2]);
  } finally {await rm(dir,{recursive:true,force:true});}
},120000);
