import { z } from "zod";
import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import type { Plan, Task } from "./contracts";

export const portraitTool = "mcp__higgsfield__generate_image";
export const portraitModel = "gpt_image_2_6";
const upload = "mcp__higgsfield__media_upload";
export const confirm = "mcp__higgsfield__media_confirm";
export const portraitStatus = "mcp__higgsfield__job_status";
const normalize = (s: string) =>
  s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export function portraitPlan(request: string): Plan | undefined {
  const s = normalize(request).replace(
    /\bcuerpo conpleto\b/g,
    "cuerpo completo",
  );
  if (
    /\b(?:cuanto (?:me )?(?:cuesta|costaria)|que (?:precio|costo)|how much|no (?:quiero|deseo) que (?:lo )?(?:cre|gener)\w*|(?:only|solo|solamente) (?:estimate|quote|el precio|la cotizacion))\b/.test(
      s,
    )
  )
    return;
  if (
    !/\b(crea(?:r|me)?|genera(?:r|me)?|genere|haz(?:me)?|quiero|dibuja|create|generate|make)\b/.test(
      s,
    ) ||
    !/\bavatar\b/.test(s) ||
    !/(cuerpo (?:completo|entero)|full[- ]body|de pies a cabeza)/.test(s) ||
    !/\b(?:4\s?k|2160\s*[x×]\s*3840)\b/.test(s) ||
    /\b(?:video|animacion|horizontal|landscape|cuadrad[oa]|square)\b|3840\s*[x×]\s*2160|\b(?:no|sin|evita|never|without)\s+(?:volver a |lo |que )?(?:cre|gener)|\b(?:solo|solamente|unicamente)\s+(?:cotiz|explic|dime|estim)|\b(?:dos|tres|varias|[2-9])\s+(?:imagenes|retratos|avatars?)\b/.test(
      s,
    )
  )
    return;
  return {
    objective: request,
    tasks: [
      {
        id: "portrait_reference",
        role: "animador",
        objective:
          "Preparar y confirmar el adjunto privado del avatar en este trabajo.",
        dependsOn: [],
        requiredTools: [upload, confirm],
        acceptance: [
          "Vincular una única referencia privada confirmada al adjunto de este trabajo.",
        ],
      },
      {
        id: "portrait_generate",
        role: "artista",
        objective: request,
        dependsOn: ["portrait_reference"],
        requiredTools: [portraitTool, portraitStatus],
        acceptance: [
          "Cotizar con la referencia confirmada, respetar el importe autorizado por la solicitud y entregar el enlace a una sola imagen vertical 4K.",
        ],
      },
      {
        id: "portrait_verify",
        role: "auditor",
        objective:
          "Comparar con el adjunto original y verificar el PNG vertical de cuerpo completo.",
        dependsOn: ["portrait_generate"],
        requiredTools: [],
        acceptance: [
          "Comprobar 2160 × 3840 píxeles, misma identidad y estilo, ambas manos y pies dentro del encuadre.",
        ],
      },
    ],
  };
}
export function portraitStage(task: Task) {
  if (
    task.id === "portrait_reference" &&
    task.role === "animador" &&
    task.dependsOn.length === 0 &&
    task.requiredTools?.includes(upload) &&
    task.requiredTools.includes(confirm)
  )
    return "reference";
  if (
    task.id === "portrait_generate" &&
    task.role === "artista" &&
    task.dependsOn.includes("portrait_reference") &&
    task.requiredTools?.includes(portraitTool) &&
    task.requiredTools.includes(portraitStatus)
  )
    return "generate";
  if (
    task.role === "auditor" &&
    ((task.id === "portrait_verify" &&
      task.dependsOn.includes("portrait_generate")) ||
      (task.id === "audit_vertical_avatar" &&
        task.dependsOn.includes("generate_vertical_avatar") &&
        /2160\s*[x×]\s*3840/i.test(task.objective)))
  )
    return "audit";
}
export function decodeParams(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}
export const portraitParams = z.strictObject({
  model: z.literal(portraitModel),
  prompt: z.string().min(1).max(7000),
  resolution: z.literal("4k"),
  aspect_ratio: z.literal("9:16"),
  size: z.literal("2160x3840"),
  output_format: z.literal("png"),
  count: z.literal(1),
  medias: z.tuple([
    z.strictObject({
      role: z.literal("image_references"),
      value: z.string().uuid(),
    }),
  ]),
});
export function quotedPortrait(raw: unknown) {
  const params = decodeParams(raw);
  if (
    !params ||
    typeof params !== "object" ||
    !("get_cost" in params) ||
    params.get_cost !== true
  )
    throw Error("Falta una cotización con el adjunto confirmado.");
  const { get_cost, ...rest } = params;
  return portraitParams.parse(rest);
}
export function samePortrait(a: unknown, b: unknown) {
  return isDeepStrictEqual(a, b);
}
export function portraitDigest(raw: unknown) {
  return createHash("sha256")
    .update(JSON.stringify(portraitParams.parse(decodeParams(raw))))
    .digest("hex");
}
export function matchesPortraitCharge(
  raw: unknown,
  charge: { ref: string; digest: string },
) {
  const params = decodeParams(raw);
  if (
    !params ||
    typeof params !== "object" ||
    !("ref" in params) ||
    params.ref !== charge.ref
  )
    return false;
  const { ref, ...request } = params;
  return portraitDigest(request) === charge.digest;
}
export function portraitQuote(text: string, expectedModel: string = portraitModel) {
  const price = /^Cost preflight for ([\w-]+):\s*[\d.]+ credits?\s*\(([\d.]+) exact\)\. No job submitted\./im.exec(text);
  const credits = Number(price?.[2]);
  const ref = /^quote_ref (quote:[\w-]+):/m.exec(text)?.[1];
  if (price?.[1] !== expectedModel || !ref || !Number.isFinite(credits) || credits <= 0)
    throw Error("El servicio no confirmó el precio de la imagen.");
  return { credits, ref };
}
export function portraitLimit(request: string) {
  const limits = [
    ...normalize(request).matchAll(/\b(\d+(?:[.,]\d+)?)\s*credit(?:os?|s)?\b/g),
  ].map((m) => Number(m[1]!.replace(",", ".")));
  return limits.length ? Math.min(...limits) : undefined;
}
