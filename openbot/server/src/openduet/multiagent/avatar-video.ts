import {createHash} from "node:crypto";
import {mkdir, mkdtemp, readFile, rename, rm, stat, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname,isAbsolute,join} from "node:path";
import {z} from "zod";
import { waveCreativeAssetUrl } from "../../plugins/creative-media-models";
import {media} from "../../plugins/blender-export";
import type {Scope} from "./store";
import {type ModelCall,responseText} from "./models";
import type {AvatarSeconds} from "./avatar-plan";
import {verifyTimeline} from "./avatar-timeline";

export function avatarPath(scope:Scope, workflow:string, revision?:number) {
  const root=process.env.OPENDUET_BLENDER_WORKSPACE;
  if (!root || !isAbsolute(root) || !z.string().uuid().safeParse(workflow).success) throw new Error("Almacenamiento de video no disponible.");
  const folder=createHash("sha256").update(JSON.stringify([scope.ownerId,scope.botId,scope.threadId])).digest("hex");
  if (revision!==undefined && (!Number.isSafeInteger(revision) || revision<1)) throw Error("Versión de video inválida.");
  return join(root,"chat",folder,workflow,revision===undefined ? "avatar.mp4" : "avatar-r"+revision+".mp4");
}
export function avatarUrl(workflow:string,revision?:number) {
  return "/api/multi-agent/"+workflow+"/avatar.mp4"+(revision===undefined ? "" : "?revision="+revision);
}
export function avatarCdn(value:string) {
  const url=new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.port ||
      url.hostname !== "d8j0ntlcm91z4.cloudfront.net") throw new Error("El archivo no pertenece al origen multimedia permitido.");
  return url.href;
}
export async function downloadAvatarMedia(raw:string,path:string,signal:AbortSignal,vendor: "higgsfield" | "wavespeed" = "higgsfield") {
  const url=vendor === "wavespeed" ? waveCreativeAssetUrl(raw) : avatarCdn(raw);
  const proc=Bun.spawn([process.platform==="win32"?"curl.exe":"curl","-4","--proto","=https","--fail","--silent","--max-time","55","--max-filesize","33554432","--retry","2","--output",path,url],{stderr:"ignore",stdout:"ignore",windowsHide:true});
  const cancel=()=>proc.kill();
  signal.addEventListener("abort",cancel,{once:true});
  try {
    if (signal.aborted) cancel();
    if (await proc.exited !== 0 || (await stat(path)).size > 33554432) throw new Error("No pude descargar el archivo multimedia ya generado.");
  } finally {signal.removeEventListener("abort",cancel);}
}
export async function checkAvatarFile(ffmpeg:string,path:string,seconds:AvatarSeconds) {
  const checked=await media(ffmpeg,["-i",path,"-map","0:v:0","-an","-f","null","-"],60000);
  const duration=/Duration:\s*00:00:(\d+\.\d+)/.exec(checked.err)?.[1];
  const frames=[...checked.err.matchAll(/frame=\s*(\d+)/g)].at(-1)?.[1];
  if (Number(duration)!==seconds || Number(frames)!==seconds*24 || !/\b24 fps\b/.test(checked.err) ||
    (seconds===10 && (!/Video: h264[^\r\n]*\b1080x1920\b/.test(checked.err) || /Stream #[^\r\n]*Audio:/.test(checked.err))))
    throw Error("El MP4 debe tener "+seconds*24+" fotogramas a 24 fps. Duración leída: "+duration+" s; fotogramas decodificados: "+frames+".");
}
export async function normalizeAvatar(ffmpeg:string,src:string,dst:string,seconds:AvatarSeconds=3) {
  const probe=await media(ffmpeg,["-i",src,"-map","0:v:0","-an","-f","null","-"],45000);
  const t=/Duration:\s*(\d+):(\d+):([\d.]+)/.exec(probe.err);
  const sourceDuration=t ? Number(t[1])*3600+Number(t[2])*60+Number(t[3]) : 0;
  if (sourceDuration < seconds-.01) throw new Error("El material generado es más corto de lo solicitado.");
  if (seconds===10 && !/Video: [^\r\n]*\b1080x1920\b/.test(probe.err)) throw Error("El proveedor no entregó el video vertical en 1080p.");
  const audio=seconds===3?["-map","0:a:0?","-af","atrim=duration=3","-c:a","aac"]:["-an"];
  await media(ffmpeg,["-y","-i",src,"-map","0:v:0",...audio,"-vf","fps=24,trim=end_frame="+(seconds*24)+",setpts=N/(24*TB)","-r","24","-fps_mode","cfr","-bf","0","-c:v","libx264","-preset","veryfast","-crf","17","-pix_fmt","yuv420p","-movflags","+faststart",dst],90000);
  await checkAvatarFile(ffmpeg,dst,seconds);
}
const findings=z.object({sameAvatar:z.boolean(),smile:z.boolean(),wave:z.boolean(),observations:z.array(z.object({frame:z.number().int().min(1).max(8),detail:z.string().min(5).max(300)})).min(2).max(8)});
export function visualVerdict(raw:string) {
  const v=findings.parse(JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/g,"")));
  if (!v.sameAvatar || !v.smile || !v.wave || new Set(v.observations.map(o=>o.frame)).size < 2) throw new Error("La inspección visual no confirmó el avatar, la sonrisa y un saludo en movimiento.");
  return v.observations.map(o=>(o.frame-1)*0.375+" s: "+o.detail);
}
export class AvatarReviewStageError extends Error {
  constructor(readonly phase:"download"|"normalize"|"reference"|"timeline"|"validate-file"|"store",cause:unknown) {
    super("No se completó la etapa de revisión.",{cause});
  }
}
export async function verifyAvatar(input:{scope:Scope;workflow:string;source:string;reference:Buffer;call:ModelCall;model:string;effort:string;signal:AbortSignal;seconds?:AvatarSeconds;publishRevision?:number;creativeBrief?:string}) {
  const ffmpeg=process.env.OPENDUET_BLENDER_FFMPEG;
  if (!ffmpeg || !isAbsolute(ffmpeg)) throw new Error("No encontré el procesador de video.");
  const dir=await mkdtemp(join(tmpdir(),"openduet-avatar-"));
  const source=join(dir,"original.mp4"), result=join(dir,"final.mp4"),ref=join(dir,"reference");
  let phase:AvatarReviewStageError["phase"]="download";
  try {
    await downloadAvatarMedia(input.source,source,input.signal);
    const seconds=input.seconds ?? 3;
    phase="normalize";
    await normalizeAvatar(ffmpeg,source,result,seconds);
    phase="reference";
    await writeFile(ref,input.reference);
    let verifiedFile=result;
    let observations:string[];
    if (seconds===10 && !input.creativeBrief) {
      phase="timeline";
      const checked=await verifyTimeline(ffmpeg,dir,result,ref,input);
      verifiedFile=checked.file;
      observations=checked.observations;
      phase="validate-file";
      if (verifiedFile!==result) await checkAvatarFile(ffmpeg,verifiedFile,seconds);
    } else {
    const image=async(file:string,filter:string)=>{
      const {out}=await media(ffmpeg,["-i",file,"-vf",filter,"-frames:v","1","-c:v","mjpeg","-q:v","6","-f","image2pipe","pipe:1"],30000);
      return {type:"input_image",image_url:"data:image/jpeg;base64,"+out.toString("base64")};
    };
    const square="scale=128:128:force_original_aspect_ratio=decrease,pad=128:128:(ow-iw)/2:(oh-ih)/2";
    const stride=seconds*24/8;
    const [portrait,frames]=await Promise.all([image(ref,square),image(result,"select=not(mod(n\\,"+stride+")),"+square+",tile=4x2")]);
    if (input.creativeBrief) {
      const response = await input.call(input.model,"low",{
        instructions:"Compara la imagen inicial y ocho muestras equidistantes de una animación con la descripción solicitada. Evalúa si mantienen el sujeto y si se aprecia el movimiento pedido. Responde con JSON {sameSubject:boolean,motionMatches:boolean,observations:[{frame:1-8,detail:string}]}, con observaciones concretas en español de al menos dos muestras distintas. Usa false si la evidencia es insuficiente.",
        input:[{role:"user",content:[{type:"input_text",text:"Descripción del encargo: "+input.creativeBrief},portrait,frames]}],
        max_output_tokens:2200,
      },input.signal);
      const assessment = z.object({sameSubject:z.boolean(),motionMatches:z.boolean(),observations:findings.shape.observations})
        .parse(JSON.parse(responseText(response).trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/g,"")));
      if (!assessment.sameSubject || !assessment.motionMatches || new Set(assessment.observations.map(o=>o.frame)).size<2)
        throw Error("No pude confirmar que la animación conserve el sujeto y muestre el movimiento pedido.");
      observations=assessment.observations.map(o=>(o.frame-1)*seconds/8+" s: "+o.detail);
    } else {
    const response=await input.call(input.model,input.effort,{instructions:"Inspecciona las imágenes como evidencia. Primera: referencia. Segunda: ocho fotogramas del video, del 1 al 8, en orden por filas. Determina si es el mismo avatar, si sonríe y si mueve la mano saludando. Una mano inmóvil levantada no basta. Describe en español diferencias concretas entre fotogramas indicando sus números. Si falta evidencia marca false. Devuelve solo JSON con sameAvatar, smile, wave (booleanos) y observations (lista de {frame,detail}).",
      input:[{role:"user",content:[{type:"input_text",text:"Compara la referencia y la secuencia."},portrait,frames]}],max_output_tokens:2200},input.signal);
    observations=visualVerdict(responseText(response));
    }
    }
    input.signal.throwIfAborted();
    phase="store";
    const dest=avatarPath(input.scope,input.workflow,input.publishRevision);
    await mkdir(dirname(dest),{recursive:true});
    const stage=dest+".tmp";
    const bytes=await readFile(verifiedFile);
    await writeFile(stage,bytes);
    await rename(stage,dest);
    return {url:avatarUrl(input.workflow,input.publishRevision),seconds,frames:seconds*24,fps:24,observations,sha256:createHash("sha256").update(bytes).digest("hex")};
  } catch (error) {
    if (input.publishRevision!==undefined) throw new AvatarReviewStageError(phase,error);
    throw error;
  } finally {await rm(dir,{recursive:true,force:true});}
}
