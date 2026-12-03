import { expiredQuote, quoteParams } from "../openduet/multiagent/avatar-plan";

export const narrationRef = "higgsfield/generate_audio";

export const higgsfieldCreativeReads = [
  "list_workspaces", "list_projects", "get_project", "list_folders",
  "list_project_assets", "get_project_asset_source", "get_project_asset_prompt",
  "list_voices", "video_analysis_status", "video_analysis_jobs",
  "get_presets", "get_preset_instructions",
] as const;

export const higgsfieldCreativeWrites = [
  "upscale_image", "outpaint_image", "remove_background", "reframe",
  "motion_control", "upscale_video", "generate_3d", "generate_audio",
  "generate_image_batch", "generate_video_batch", "generate_audio_batch",
  "video_analysis_create",
] as const;

export const higgsfieldSpecialistRefs = [...higgsfieldCreativeReads, ...higgsfieldCreativeWrites]
  .map((name) => "higgsfield/" + name);

export function isHiggsfieldCreativeWrite(ref: string) {
  return (higgsfieldCreativeWrites as readonly string[]).some((name) => ref === "higgsfield/" + name);
}

const creativeLabels = {
  upscale_image: "aumentar la resolución de la imagen",
  outpaint_image: "ampliar el lienzo de la imagen",
  remove_background: "quitar el fondo",
  reframe: "cambiar el encuadre del video",
  motion_control: "transferir el movimiento de la referencia al personaje",
  upscale_video: "aumentar la resolución del video",
  generate_3d: "crear el modelo 3D",
  generate_audio: "crear el audio",
  generate_image_batch: "generar las imágenes del lote",
  generate_video_batch: "generar los videos del lote",
  generate_audio_batch: "generar los audios del lote",
  video_analysis_create: "analizar el video",
} satisfies Record<(typeof higgsfieldCreativeWrites)[number], string>;

export function higgsfieldCreativeQuestion(ref: string) {
  if (!isHiggsfieldCreativeWrite(ref)) return;
  const name = ref.slice("higgsfield/".length) as keyof typeof creativeLabels;
  return "¿Autorizas " + creativeLabels[name] + " una sola vez? Esta operación puede usar créditos.";
}

/** The provider documents these no-submit preflights on the generation tool. */
export function isHiggsfieldCreativeQuote(ref: string, args: Record<string, unknown>) {
  if (!["upscale_image", "outpaint_image", "reframe", "generate_3d", "generate_audio"]
    .some((name) => ref === "higgsfield/" + name))
    return false;
  if (Object.keys(args).some((name) => name !== "params")) return false;
  try {
    const params: unknown = typeof args.params === "string" ? JSON.parse(args.params) : args.params;
    if (!params || typeof params !== "object" || Array.isArray(params) ||
        !("get_cost" in params) || params.get_cost !== true)
      return false;
    if (ref !== narrationRef) return true;
    const audio = params as Record<string, unknown>;
    return audio.model === "elevenlabs_v4" && typeof audio.prompt === "string" &&
      Array.isArray(audio.dialogue) && audio.dialogue.length === 1 &&
      audio.dialogue.every((speaker) => speaker && typeof speaker === "object" &&
        Object.keys(speaker).every((key) => ["text", "voice_type", "voice_id"].includes(key)) &&
        speaker.text === audio.prompt && speaker.voice_type === "preset" &&
        typeof speaker.voice_id === "string" && /^[\da-f-]{36}$/i.test(speaker.voice_id)) &&
      Object.keys(audio).every((key) =>
        ["model", "prompt", "dialogue", "stability", "similarity_boost", "batch_size", "get_cost"].includes(key)) &&
      (audio.batch_size === undefined || audio.batch_size === 1) &&
      [audio.stability, audio.similarity_boost].every((value) =>
        value === undefined || (typeof value === "number" && value >= 0 && value <= 1));
  } catch {
    return false;
  }
}

export type NarrationCharge = {
  ref: string;
  credits: number;
  order: Record<string, unknown>;
};

/** Read the provider's no-submission receipt in either MCP representation. */
export function narrationPrice(text: string) {
  let ref: unknown;
  let credits: unknown;
  try {
    const data = JSON.parse(text);
    if (!data || typeof data !== "object" || Array.isArray(data) || data.error || ["results", "jobs"].some(
      key => key in data && (!Array.isArray(data[key]) || data[key].length > 0),
    )) return;
    ref = data.quote_ref;
    credits = data.cost?.credits_exact;
  } catch {
    const price = /^Cost preflight for elevenlabs_v4:\s*[\d.]+ credits?\s*\(([\d.]+) exact\)\. No job submitted\./im.exec(text);
    if (!price || /\bsubmitted\s+\d+\s+jobs?\b/i.test(text)) return;
    ref = /^quote_ref (quote:[A-Za-z0-9_-]+):/m.exec(text)?.[1];
    credits = Number(price[1]);
  }
  if (typeof ref !== "string" || !/^quote:[A-Za-z0-9_-]{1,200}$/.test(ref) ||
      typeof credits !== "number" || !Number.isFinite(credits) || credits <= 0)
    return;
  return { ref, credits };
}

export function narrationOrder(args: Record<string, unknown>) {
  if (!isHiggsfieldCreativeQuote(narrationRef, args)) return;
  return quoteParams(args.params);
}

/**
 * Resubmit only when the service explicitly rejected the expired reference
 * before creating a job, and the same order still costs the approved amount.
 */
export async function submitQuotedNarration<T extends { isError: boolean; text: string }>(
  charge: NarrationCharge,
  invoke: (params: string) => Promise<T>,
) {
  // The provider validates the speech prompt before resolving the quote reference.
  // The client can only supply the reference. Recover the prompt from the approved order.
  const submit = (ref: string) => invoke(JSON.stringify({ model: "elevenlabs_v4", prompt: charge.order.prompt, ref }));
  const result = await submit(charge.ref);
  if (!result.isError || !expiredQuote(result.text, charge.ref)) return result;
  const renewed = await invoke(JSON.stringify(charge.order));
  const next = renewed.isError ? undefined : narrationPrice(renewed.text);
  if (!next || next.ref === charge.ref || next.credits !== charge.credits)
    return { ...renewed, isError: true, text: "La cotización de la voz cambió o no se pudo renovar. No se generó el audio." };
  return submit(next.ref);
}
