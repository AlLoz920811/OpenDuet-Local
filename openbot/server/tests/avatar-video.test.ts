import {describe,expect,test} from "bun:test";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {avatarPlan,parseAvatarQuote} from "../src/openduet/multiagent/avatar-plan";
import {avatarCdn,normalizeAvatar,visualVerdict} from "../src/openduet/multiagent/avatar-video";
import {avatarChargeQuestion} from "@openbot/shared/avatar-charge";
import {media} from "../src/plugins/blender-export";

describe("animación del retrato",()=>{
  test("elige al Animador y respeta revisión sin generación",()=>{
    const text="Crea otro video de 3 segundos con la imagen del avatar donde sonría y salude con la mano.";
    expect(avatarPlan(text)?.tasks.map(t=>t.role)).toEqual(["animador"]);
    expect(avatarPlan("No generes el video. "+text)).toBeUndefined();
    expect(avatarPlan("Revisa el video de 3 segundos del avatar saludando y sonriendo")).toBeUndefined();
  });
  test("vincula una cotización exacta al cargo único",()=>{
    const quote=parseAvatarQuote("Cost preflight for kling3_0_turbo: 4.5 credits (4.5 exact). No job submitted.\nquote_ref quote:abcdef: payment");
    expect(avatarChargeQuestion({toolRef:"higgsfield/generate_video",target:{avatarCharge:quote}})).toContain("4.5 créditos");
    expect(()=>parseAvatarQuote("approximately 4 credits")).toThrow();
    expect(()=>avatarCdn("https://d8j0ntlcm91z4.cloudfront.net.evil.test/file")).toThrow();
  });
  test("una mano estática o un solo fotograma no prueban un saludo",()=>{
    const observations=[{frame:1,detail:"mano levantada"},{frame:6,detail:"mano desplazada"}];
    const v={sameAvatar:true,smile:true,wave:true,observations};
    expect(visualVerdict(JSON.stringify(v))).toHaveLength(2);
    expect(()=>visualVerdict(JSON.stringify({...v,wave:false}))).toThrow();
    expect(()=>visualVerdict(JSON.stringify({...v,observations:[observations[0],observations[0]]}))).toThrow();
  });
  test.skipIf(!process.env.OPENDUET_BLENDER_FFMPEG)("corrige el fotograma sobrante y rechaza clips cortos",async()=>{
    const dir=await mkdtemp(join(tmpdir(),"avatar-test-"));
    const executable=process.env.OPENDUET_BLENDER_FFMPEG!;
    try{
      for(const frames of [73,50]){
        const src=join(dir,"source"+frames+".mp4");
        await media(executable,["-f","lavfi","-i","testsrc2=size=80x80:rate=24","-frames:v",String(frames),"-c:v","libx264",src],12000);
        const check=normalizeAvatar(executable,src,join(dir,"verified.mp4"));
        if(frames===73) await check; else await expect(check).rejects.toThrow("más corto");
      }
    } finally{await rm(dir,{recursive:true,force:true});}
  },30000);
});
