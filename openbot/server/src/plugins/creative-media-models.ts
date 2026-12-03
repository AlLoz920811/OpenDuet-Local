import { z } from "zod";

export const creativeCategories = {
  image: "generación de imágenes",
  image_edit: "edición de imágenes",
  video: "animación",
  avatar: "animación de avatares",
  voice: "locución",
  audio: "generación de audio",
  motion: "transferencia de movimiento",
  video_edit: "edición de video",
  video_extend: "extensión de video",
} as const;

export const creativeKind = z.enum(creativeCategoriesKeys());
function creativeCategoriesKeys() {
  return Object.keys(creativeCategories) as (keyof typeof creativeCategories)[];
}
export type CreativeKind = keyof typeof creativeCategories;
export const creativeRoles = {
  image: "artista", image_edit: "artista", video: "animador", avatar: "animador",
  voice: "guionista", audio: "animador", motion: "animador", video_edit: "auditor",
  video_extend: "tecnico_render",
} as const satisfies Record<CreativeKind, string>;

const url = z.url({ protocol: /^https$/ }).max(2_000).refine(value => {
  const parsed = new URL(value);
  return !parsed.username && !parsed.password && !parsed.port &&
    !parsed.hostname.includes(":") && !/^\d/.test(parsed.hostname) &&
    /\.[a-z]{2,}$/i.test(parsed.hostname) &&
    !/\.(?:internal|local|localhost|test|invalid)$/i.test(parsed.hostname);
});
export const creativeMediaRequest = z.strictObject({
  kind: creativeKind,
  prompt: z.string().trim().min(1).max(4000),
  image: url.nullish(), video: url.nullish(), audio: url.nullish(),
  voiceId: z.string().regex(/^[a-zA-Z0-9_-]{6,80}$/).nullish(),
  seconds: z.number().int().min(1).max(30).nullish(),
  ratio: z.enum(["1:1", "9:16", "16:9", "3:2", "2:3", "3:4", "4:3"]).nullish(),
  resolution: z.enum(["1k", "2k", "4k", "480p", "720p", "1080p"]).nullish(),
  detailed: z.boolean().nullish(),
  quoteOnly: z.boolean().nullish(),
  maxUsd: z.number().positive().finite().nullish(),
  sound: z.boolean().nullish(),
});
export type CreativeMediaRequest = z.infer<typeof creativeMediaRequest>;
export function waveCreativeAssetUrl(value: string) {
  const parsed = url.safeParse(value).data;
  const asset = parsed && new URL(parsed);
  // Native predictions can return this distribution instead of the public CDN alias.
  const allowed = asset && (asset.hostname === "cdn.wavespeed.ai" ||
    (asset.hostname === "d2h7xmz5gqybh9.cloudfront.net" && asset.pathname.startsWith("/output/")));
  if (!parsed || !allowed || /[()\s]/.test(parsed))
    throw new Error("El enlace del archivo no pertenece al origen de medios permitido.");
  return parsed;
}
export const creativeMediaTool = "motion_creative_media";
export const creativeMediaNotice = (kind: CreativeKind) =>
  "Servicio de " + creativeCategories[kind] + " no disponible. Favor de contactar a soporte técnico.";
export const creativeMediaNotices = creativeCategoriesKeys().map(creativeMediaNotice);
export class CreativeMediaUnavailable extends Error {
  constructor(readonly kind: CreativeKind) { super(creativeMediaNotice(kind)); }
}

const imageModels = {
  nano: "google/nano-banana-2-lite/text-to-image",
  nanoEdit: "google/nano-banana-2-lite/edit",
  sunburst: "openai/gpt-image-2.6-sunburst/text-to-image",
  sunburstEdit: "openai/gpt-image-2.6-sunburst/edit",
  oldSunburst: "openai/gpt-image-2.5-sunburst/text-to-image",
  oldEdit: "openai/gpt-image-2.5-sunburst/edit",
  flare: "openai/gpt-image-2.5-flare/text-to-image",
  seedream: "bytedance/seedream-v5.0-flash",
  turbo: "wavespeed-ai/z-image/turbo",
} as const;
const videoModels = {
  klingText: "kwaivgi/kling-v3.0-pro/text-to-video",
  klingImage: "kwaivgi/kling-v3.0-pro/image-to-video",
  turboText: "kwaivgi/kling-v3-turbo-pro/text-to-video",
  turboImage: "kwaivgi/kling-v3-turbo-pro/image-to-video",
  minimaxText: "wavespeed-ai/minimax-h3/text-to-video",
  minimaxImage: "wavespeed-ai/minimax-h3/image-to-video",
  seedanceText: "bytedance/seedance-2.5/text-to-video",
  seedanceImage: "bytedance/seedance-2.5/image-to-video",
  avatar: "kwaivgi/kling-v2-ai-avatar-pro",
  avatarBackup: "kwaivgi/kling-v2-ai-avatar-standard",
  motion: "kwaivgi/kling-v3.0-pro/motion-control",
  motionBackup: "kwaivgi/kling-v2.6-pro/motion-control",
  edit: "kwaivgi/kling-video-o3-pro/video-edit",
  editBackup: "kwaivgi/kling-video-o3-std/video-edit",
  edit4k: "kwaivgi/kling-video-o3-4k/video-edit",
  editMiniMax: "wavespeed-ai/minimax-h3/video-edit",
  extend: "wavespeed-ai/minimax-h3/video-extend",
  extendBackup: "bytedance/seedance-2.5/video-extend",
} as const;
const waveVoice = "elevenlabs/eleven-v4";
const waveAudio = "bytedance/seed-audio-1.0";
const waveAudioBackup = "bytedance/seed-audio-1.5/text-to-audio";
const waveMirelo = "mirelo-ai/sfx-2.0/text-to-audio";
export const creativeWaveModels: ReadonlySet<string> = new Set([
  ...Object.values(imageModels), ...Object.values(videoModels), waveVoice, waveAudio, waveAudioBackup, waveMirelo,
]);

export type CreativeModelOrder = {
  model: string;
  ref: "wavespeed/run_model" | "elevenlabs-cli/text_to_dialogue" | "higgsfield/generate_video";
  input: Record<string, unknown>;
};

const textVideoPreflight = z.strictObject({
  model: z.literal("seedance_2_5"), mode: z.literal("t2v"),
  prompt: z.string().min(1).max(4000), count: z.literal(1),
  duration: z.number().int().min(4).max(30), generate_audio: z.boolean(),
  resolution: z.enum(["480p","720p","1080p","4k"]),
  aspect_ratio: z.enum(["16:9","9:16","1:1","3:4","4:3"]),
  get_cost: z.literal(true),
});
export function isCreativeTextVideoQuote(params: unknown) {
  if (typeof params === "string") {
    try { params = JSON.parse(params); } catch { return false; }
  }
  return textVideoPreflight.safeParse(params).success;
}

export function validCreativeInputs(request: CreativeMediaRequest) {
  const { kind, image, video, audio, voiceId, prompt } = request;
  if (kind === "image_edit" && !image) return "Comparte la imagen que quieres editar.";
  if (kind === "avatar" && (!image || !audio)) return "Comparte el retrato y el audio para verificar la sincronización.";
  if (kind === "motion" && (!image || !video)) return "Comparte el retrato y el video de referencia del movimiento.";
  if ((kind === "video_edit" || kind === "video_extend") && !video) return "Comparte el video original.";
  if (kind === "voice" && (!voiceId || prompt.length > 2_000)) return "Indica el ID de voz y un texto de hasta 2 000 caracteres.";
}

export function creativeModelOrders(request: CreativeMediaRequest): CreativeModelOrder[] {
  const orders: CreativeModelOrder[] = [];
  const add = (model: string, input: Record<string, unknown>) => {
    orders.push({ model, ref: "wavespeed/run_model", input });
  };
  const { kind, prompt, image, video, audio, voiceId, detailed, resolution, sound } = request;
  const ratio = request.ratio ?? (kind === "video" ? "16:9" : "1:1");
  const seconds = request.seconds ?? 5;
  if (validCreativeInputs(request)) return orders;

  switch (kind) {
    case "image":
    case "image_edit": {
      const size = resolution ?? "1k";
      if (!["1k", "2k", "4k"].includes(size)) break;
      const standard = { prompt, aspect_ratio: ratio, output_format: "png" };
      const gpt = { ...standard, resolution: size, quality: detailed ? "high" : "medium" };
      const nano = size === "1k" && !detailed;
      if (kind === "image_edit") {
        add(imageModels.sunburstEdit, { ...gpt, images: [image] });
        add(imageModels.oldEdit, { ...gpt, images: [image] });
        if (nano) add(imageModels.nanoEdit, { ...standard, images: [image] });
      } else {
        if (nano) add(imageModels.nano, standard);
        add(imageModels.sunburst, { ...gpt, complexity: detailed ? "high" : "low" });
        add(imageModels.oldSunburst, gpt);
        add(imageModels.flare, gpt);
        if (!detailed && size !== "4k") add(imageModels.seedream, { ...standard, resolution: size });
        if (nano) {
          const dimensions = { "1:1":"1024*1024", "9:16":"576*1024", "16:9":"1024*576",
            "3:2":"1056*704", "2:3":"704*1056", "3:4":"768*1024", "4:3":"1024*768" };
          add(imageModels.turbo, { prompt, size: dimensions[ratio], output_format: "png" });
        }
      }
      break;
    }
    case "video": {
      const base = { prompt, duration: seconds, ...(image ? { image } : { aspect_ratio: ratio }) };
      const kling = seconds >= 3 && seconds <= 15 && !resolution &&
        (!request.ratio || ["16:9", "9:16", "1:1"].includes(ratio));
      if (kling) add(image ? videoModels.klingImage : videoModels.klingText, { ...base, sound: sound ?? false });
      if (seconds >= 4 && seconds <= 15 && ratio !== "3:2" && ratio !== "2:3" &&
          (!resolution || ["480p","720p","1080p","4k"].includes(resolution)))
        add(image ? videoModels.seedanceImage : videoModels.seedanceText,
          { ...base, resolution: resolution ?? "720p", generate_audio: sound ?? false, output_format: "mp4" });
      if (seconds >= 3 && seconds <= 15 && sound !== true &&
          (!resolution || resolution === "480p" || resolution === "1080p") &&
          ratio !== "3:2" && ratio !== "2:3")
        add(image ? videoModels.minimaxImage : videoModels.minimaxText,
          { ...base, resolution: resolution ?? "768p" });
      if (kling && sound !== true) add(image ? videoModels.turboImage : videoModels.turboText, base);
      const otherAccount = textVideoPreflight.safeParse({
        model: "seedance_2_5", mode: "t2v", prompt, count: 1, duration: seconds,
        aspect_ratio: ratio, resolution: resolution ?? "720p", generate_audio: sound ?? false, get_cost: true,
      }).data;
      if (!image && otherAccount) orders.push({ model: otherAccount.model, ref: "higgsfield/generate_video", input: otherAccount });
      break;
    }
    case "avatar":
      if (!request.seconds && !request.ratio && !resolution) {
        add(videoModels.avatar, { prompt, image, audio });
        add(videoModels.avatarBackup, { prompt, image, audio });
      }
      break;
    case "voice":
      orders.push({ model: "eleven_v4", ref: "elevenlabs-cli/text_to_dialogue", input: { inputs: [{ text: prompt, voice_id: voiceId }] } });
      add(waveVoice, { text: prompt, voice_id: voiceId });
      break;
    case "audio":
      add(waveAudio, { prompt, ...(audio ? { audios: [audio] } : {}), ...(request.seconds ? { duration: seconds } : {}), output_format: "mp3" });
      if (!audio) {
        add(waveAudioBackup, { prompt, duration: seconds, output_format: "mp3" });
        add(waveMirelo, { prompt, duration: seconds, output_format: "mp3" });
      }
      break;
    case "motion":
      if (!request.seconds && !request.ratio && !resolution) {
        const input = { prompt, image, video, character_orientation: "video", keep_original_sound: sound ?? false };
        add(videoModels.motion, input);
        add(videoModels.motionBackup, input);
      }
      break;
    case "video_edit": {
      const sources = { prompt, video, ...(image ? { images: [image] } : {}), keep_original_sound: sound ?? true };
      if (!request.seconds && !request.ratio) {
        if (!resolution) {
          add(videoModels.edit, sources);
          add(videoModels.editBackup, sources);
        } else if (resolution === "4k") add(videoModels.edit4k, sources);
      }
      if (sound === false && seconds >= 3 && seconds <= 15 && (!resolution || resolution === "480p" || resolution === "1080p") &&
          ratio !== "3:2" && ratio !== "2:3") add(videoModels.editMiniMax, {
        prompt, video, ...(image ? { reference_images: [image] } : {}), generate_audio: false,
        aspect_ratio: ratio, ...(request.seconds ? { duration: seconds } : {}), resolution: resolution ?? "768p",
      });
      break;
    }
    case "video_extend":
      if (seconds >= 3 && seconds <= 15 && sound !== true &&
          (!resolution || resolution === "480p" || resolution === "1080p"))
        add(videoModels.extend, { prompt, video, duration: seconds, resolution: resolution ?? "768p" });
      if (seconds >= 4 && seconds <= 30 && (!resolution || ["480p","720p","1080p","4k"].includes(resolution)))
        add(videoModels.extendBackup, { prompt, video, duration: seconds, resolution: resolution ?? "720p", generate_audio: sound ?? false });
      break;
  }
  return orders;
}

