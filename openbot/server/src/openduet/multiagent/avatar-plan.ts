import { z } from "zod";
import type { Plan, Task } from "./contracts";

export const videoTool = "mcp__higgsfield__generate_video";
export const missingAvatarModelRejection = "El servicio multimedia devolvió un error: Input validation error: Invalid arguments for tool generate_video: params: model: Invalid input: expected string, received undefined";
export const statusTool = "mcp__higgsfield__job_status";
export type AvatarSeconds = 3 | 10;
const normalized = (request: string) => request.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
export function avatarSeconds(request: string): AvatarSeconds | undefined {
  const s = normalized(request);
  if (!/\b(?:crea(?:r|me)?|genera(?:r|me)?|genere|creacion|haz(?:me)?|anima(?:r)?|quiero|produce|realiza|make|create|animate)\b/.test(s) ||
      !/\b(?:video|clip|animacion|animation)\b/.test(s) || !/\b(?:avatar|retrato|foto|imagen|portrait)\b/.test(s) ||
      !/\b(?:salud\w*|wav\w*)/.test(s) ||
      /\b(?:no|sin|evita|never|without)\s+(?:volver a |lo |que )?(?:cre|gener|anim|salud|sonr)|\b(?:solo|solamente)\s+(?:cotiz|explic|dime|estim)|\b(?:cuanto (?:cuesta|costaria)|how much)\b|[?¿]/.test(s)) return;
  if (/\b(?:10|diez|ten)\s*(?:s\b|segundos?|seconds?)/.test(s)) {
    if (/\b1080\s*p\b|1080\s*[x×]\s*1920/.test(s) && /\b(?:parpade\w*|blink\w*)/.test(s) &&
        /\b(?:volte\w*|gir\w*|mira\w*|turn\w*)/.test(s) &&
        /\b(?:regres\w*|regrez\w*|vuelv\w*|volver|return\w*)/.test(s) &&
        !/\b(?:horizontal|landscape|con (?:sonido|audio|musica)|with (?:sound|audio|music))\b/.test(s)) return 10;
    return;
  }
  if (/\b(?:3|tres|three)\s*(?:s\b|segundos?|seconds?)/.test(s) && /\b(?:sonr\w*|smil\w*)/.test(s)) return 3;
}
export function avatarPlan(request: string): Plan | undefined {
  const seconds = avatarSeconds(request);
  if (!seconds) return;
  const acceptance = seconds === 3
    ? "Entrega un MP4 de tres segundos exactos. Verifica la identidad visual del avatar, la sonrisa y el movimiento de saludo con varios fotogramas."
    : "Entrega un MP4 vertical de 1080 × 1920, de diez segundos exactos. Comprueba con fotogramas la identidad, el saludo y retorno al segundo tres, el parpadeo durante la pausa, los dos giros desde el segundo seis y la postura final. Corrige localmente cualquier desfase antes de entregar.";
  return {objective:request,tasks:[{id:"avatar",role:"animador",objective:request,acceptance:[acceptance],
    requiredTools:[videoTool,statusTool,"mcp__higgsfield__media_upload","mcp__higgsfield__media_confirm"],dependsOn:[]}]};
}
export function isAvatarTask(task: Task) {
  return task.id === "avatar" && task.role === "animador" && !!avatarPlan(task.objective) &&
    task.requiredTools?.includes(videoTool);
}
const mediaReference = z.tuple([z.strictObject({role:z.literal("start_image"), value:z.string().uuid()})]);
const timelineOrder = z.strictObject({
  model:z.literal("seedance_2_5"), mode:z.literal("omni_reference"), duration:z.literal(10), resolution:z.literal("1080p"),
  aspect_ratio:z.literal("9:16"), count:z.literal(1), generate_audio:z.literal(false), medias:mediaReference,
  prompt:z.string().min(1).max(4000)
});
export type TimelineOrder = z.infer<typeof timelineOrder>;
export function quoteParams(raw:unknown): Record<string,unknown> | undefined {
  try {
    const value = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch {}
}
export function timelineQuoteOrder(raw:unknown) {
  const value = quoteParams(raw);
  if (value?.get_cost !== true) throw Error("Falta la cotización del video con el PNG confirmado.");
  const {get_cost, ...rest} = value;
  return timelineOrder.parse(rest);
}
export function isVideoPreflight(raw:unknown) {
  const value=quoteParams(raw);
  if (!value || value.get_cost!==true || "ref" in value || value.count!==1) return false;
  if (value.model==="seedance_2_5") {
    const {get_cost,...order}=value;
    return timelineOrder.safeParse(order).success;
  }
  return value.model==="kling3_0_turbo" && value.duration===3 && mediaReference.safeParse(value.medias).success;
}
export function videoParams(seconds:AvatarSeconds, media:string, objective:string) {
  const scene = objective.slice(0,1800);
  if (seconds === 10) return timelineOrder.parse({
    model:"seedance_2_5", mode:"omni_reference", duration:10, resolution:"1080p", aspect_ratio:"9:16", count:1,
    generate_audio:false, medias:[{role:"start_image",value:media}],
    prompt:"Locked-off static camera, single continuous full-body shot, no text. Preserve the exact character, clothing, proportions and style of the reference. Keep hands and feet visible. 0–3 s: wave one hand clearly side to side, return to the initial neutral pose by 3 s. 3–4 s: hold. 4–6 s: stay facing forward with still body and hands; visibly close and reopen the eyes in a natural blink. 6–9 s: turn to look first to one side and then the other. By 10 s: return fully to the initial forward-facing pose. User's direction: "+scene
  });
  return {model:"kling3_0_turbo",duration:3,count:1,medias:[{role:"start_image",value:media}],
    prompt:"Animate the reference avatar as the same character, preserving face, clothing and style. Single continuous fixed medium shot with face and hand visible. Smile warmly and wave hello with an open hand moving side to side twice. Additional direction: "+scene};
}
export function parseAvatarQuote(text: string, seconds:AvatarSeconds = 3) {
  const cost = /^Cost preflight for (\w+):\s*[\d.]+ credits?\s*\(([\d.]+) exact\)\. No job submitted\./im.exec(text);
  const ref = /^quote_ref (quote:[A-Za-z0-9_-]+):/m.exec(text)?.[1];
  const credits = Number(cost?.[2]);
  if (cost?.[1] !== (seconds === 3 ? "kling3_0_turbo" : "seedance_2_5") || !ref || !Number.isFinite(credits) || credits <= 0)
    throw new Error("La cotización no confirmó el modelo y el importe exactos. No envié el video.");
  return {ref, credits, seconds};
}
export function chargeRefMatches(raw:unknown, ref:string) {
  const args = quoteParams(raw);
  return !!args && Object.keys(args).length === 1 && args.ref === ref;
}
export function expiredQuote(text:string, ref:string) {
  // Only the vendor's explicit invalid request guarantees the action was rejected before submission.
  const match = /^Invalid request: Quote "(quote:[\w-]+)" is unknown or has expired\b/.exec(text.trim());
  if (/\bsubmitted\s+\d+\s+jobs?\b/i.test(text)) return false;
  return match?.[1] === ref;
}
export async function submitQuotedVideo<T extends {isError:boolean;text:string}>(
  approved:{ref:string; credits:number; order:TimelineOrder},
  invoke:(params:string)=>Promise<T>,
) {
  // Keep the approval digest stable. The provider also requires the previously quoted model on the wire.
  const submit = (ref: string) => invoke(JSON.stringify({model: approved.order.model, ref}));
  const result = await submit(approved.ref);
  if (!result.isError || !expiredQuote(result.text,approved.ref)) return result;
  const renewed=await invoke(JSON.stringify({...approved.order,get_cost:true}));
  if (renewed.isError) throw Error("La renovación de la cotización falló antes de crear el video.");
  const next=parseAvatarQuote(renewed.text,10);
  if (next.credits > approved.credits) throw Error("La cotización cambió a "+next.credits+" créditos y supera el importe aprobado de "+approved.credits+".");
  if (next.ref === approved.ref) throw Error("La cotización vencida no se renovó.");
  return submit(next.ref);
}
