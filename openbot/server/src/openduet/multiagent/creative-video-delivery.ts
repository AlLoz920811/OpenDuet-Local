import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rename, rm, rmdir, stat } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { z } from "zod";
import { media } from "../../plugins/blender-export";
import type { CreativeMediaRequest, CreativeModelOrder } from "../../plugins/creative-media-models";
import { avatarPath, downloadAvatarMedia } from "./avatar-video";
import { WorkflowWaiting } from "./contracts";
import type { Scope } from "./store";

const outputFps = 24;
const maxRoundingError = 3 / outputFps;
export const creativeVideoCheck = "motion_verificar_duracion";
const targetSeconds = z.number().int().min(1).max(30);

export type VideoTarget = { seconds: number; ratio?: string };
export type VideoSource = {
  jobId: string;
  url: string;
  provider: "wavespeed" | "higgsfield";
};
export const videoDeliveryReceipt = z.object({
  jobId: z.string().regex(/^[A-Za-z0-9_-]{1,120}$/),
  seconds: targetSeconds,
  sourceSeconds: z.number().finite().positive(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  adjusted: z.boolean(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
export type VideoDeliveryReceipt = z.infer<typeof videoDeliveryReceipt>;

export function creativeVideoTarget(request: CreativeMediaRequest, order: CreativeModelOrder): VideoTarget | undefined {
  if (request.kind !== "video" && request.kind !== "video_edit") return;
  const seconds = targetSeconds.safeParse(request.seconds ?? (request.kind === "video" ? order.input.duration : undefined)).data;
  if (!seconds) return;
  const ratio = request.ratio ?? (typeof order.input.aspect_ratio === "string" ? order.input.aspect_ratio : undefined);
  return { seconds, ratio };
}

export function creativeVideoPath(scope: Scope, workflow: string, task: string) {
  if (!/^[a-z][a-z0-9_-]{0,39}$/.test(task)) throw new Error("Identificador de video inválido.");
  return join(dirname(avatarPath(scope, workflow)), "video", task + ".mp4");
}

export function creativeVideoUrl(workflow: string, task: string) {
  return "/api/multi-agent/" + workflow + "/video/" + task + ".mp4";
}

export function savedVideoAdjustment(text: string) {
  const request = text.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();
  if (!/^(?:(?:ahora|por favor)[, ]+)*(?:ajusta|corrige|verifica|normaliza)\b/.test(request) ||
      !/\b(?:duracion|segundos?)\b/.test(request) || !/\b(?:video|mp4)\b/.test(request) ||
      !/\b(?:recibo|ya generado|guardado|existente)\b/.test(request)) return;
  const ids = [...new Set(request.match(/\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/g))];
  if (ids.length === 1 && z.uuid().safeParse(ids[0]).success) return ids[0];
}

type Box = { type: string; at: number; end: number };
function* boxes(bytes: Buffer, start: number, end: number): Iterable<Box> {
  for (let at = start; at + 8 <= end;) {
    const type = bytes.toString("ascii", at + 4, at + 8);
    const compact = bytes.readUInt32BE(at);
    const header = compact === 1 ? 16 : 8;
    if (at + header > end) return;
    const size = compact === 1 ? Number(bytes.readBigUInt64BE(at + 8)) : compact || end - at;
    if (!Number.isSafeInteger(size) || size < header || size > end - at) return;
    yield { type, at: at + header, end: at + size };
    at += size;
  }
}

/** Read the MP4 movie clock precisely, without rounding the decoder's printed duration. */
export function mp4Clock(bytes: Buffer) {
  const top = [...boxes(bytes, 0, bytes.length)];
  if (!top.some(box => box.type === "ftyp")) return;
  const movie = top.find(box => box.type === "moov");
  if (!movie) return;
  const header = [...boxes(bytes, movie.at, movie.end)].find(box => box.type === "mvhd");
  if (!header) return;
  const version = bytes[header.at];
  if (version !== 0 && version !== 1) return;
  const offset = header.at + (version === 1 ? 20 : 12);
  if (offset + (version === 1 ? 12 : 8) > header.end) return;
  const scale = bytes.readUInt32BE(offset);
  const ticks = version === 1 ? bytes.readBigUInt64BE(offset + 4) : BigInt(bytes.readUInt32BE(offset + 4));
  if (scale > 0 && ticks > 0n) return { scale, ticks };
}

async function inspectVideo(ffmpeg: string, file: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const { out, err } = await media(ffmpeg, [
    "-xerror", "-i", file, "-map", "0:v:0", "-an", "-sn", "-dn",
    "-progress", "pipe:1", "-nostats", "-f", "null", "-",
  ], 45_000);
  signal.throwIfAborted();
  const video = /Video: wrapped_avframe[^\r\n]*?\b(\d{2,5})x(\d{2,5})\b([^\r\n]*)/.exec(err);
  const end = [...out.toString().matchAll(/^out_time_us=(\d+)\r?$/gm)].at(-1)?.[1];
  const duration = Number(end) / 1_000_000;
  if (!video || !Number.isFinite(duration) || duration <= 0)
    throw new WorkflowWaiting("Conservé el recibo, pero no pude confirmar la duración y los fotogramas del video.");
  const rotation = [...err.matchAll(/rotation of ([+-]?\d+(?:\.\d+)?) degrees/g)].at(-1)?.[1];
  const sar = /\bSAR (\d+):(\d+)\b/.exec(video[3] ?? "");
  return { duration, width: Number(video[1]), height: Number(video[2]),
    sar: sar ? Number(sar[1]) / Number(sar[2]) : 1,
    browserCodec: /Stream #0:[^\r\n]*Video: h264\b/i.test(err), rotated: !!Number(rotation) };
}

function matchesFormat(video: Awaited<ReturnType<typeof inspectVideo>>, ratio?: string) {
  if (!ratio) return true;
  const [w, h] = ratio.split(":").map(Number);
  return !!w && !!h && video.sar === 1 && video.width * h === video.height * w;
}

export async function normalizeCreativeVideo(ffmpeg: string, input: string, output: string,
  target: VideoTarget, signal: AbortSignal) {
  const { seconds, ratio } = target;
  targetSeconds.parse(seconds);
  const original = await inspectVideo(ffmpeg, input, signal);
  if (!matchesFormat(original, ratio))
    throw new WorkflowWaiting("El video recibido no tiene la relación de aspecto solicitada. Conservé el recibo.");
  if (original.duration < seconds - maxRoundingError)
    throw new WorkflowWaiting("El video recibido es más corto de lo solicitado. Conservé el recibo para revisarlo.");
  const sourceBytes = await readFile(input, { signal });
  const before = mp4Clock(sourceBytes);
  const adjusted = !(before && before.ticks === BigInt(seconds * before.scale) &&
    Math.abs(original.duration - seconds) <= 0.001 && original.browserCodec && !original.rotated);

  if (adjusted) {
    // With a small frame-grid shortfall, hold only the last original frame.
    const padding = original.duration < seconds ? ",tpad=stop_mode=clone:stop_duration=" + maxRoundingError : "";
    await media(ffmpeg, [
      "-xerror", "-y", "-i", input, "-map", "0:v:0", "-map", "0:a:0?",
      "-vf", "fps=" + outputFps + padding + ",trim=end_frame=" + seconds * outputFps + ",setpts=N/(" + outputFps + "*TB)",
      "-af", "apad,atrim=duration=" + seconds + ",asetpts=PTS-STARTPTS",
      "-r", String(outputFps), "-fps_mode", "cfr", "-t", String(seconds), "-c:v", "libx264",
      "-preset", "veryfast", "-crf", "17", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart", output,
    ], 90_000);
  }
  const measured = adjusted ? await inspectVideo(ffmpeg, output, signal) : original;
  const path = adjusted ? output : input;
  if ((await stat(path)).size > 64 * 1024 * 1024)
    throw new WorkflowWaiting("El MP4 verificado supera el tamaño admitido para esta entrega.");
  const bytes = adjusted ? await readFile(output, { signal }) : sourceBytes;
  const clock = mp4Clock(bytes);
  if (!clock || clock.ticks !== BigInt(seconds * clock.scale) ||
      Math.abs(measured.duration - seconds) > 0.001 || !matchesFormat(measured, ratio))
    throw new WorkflowWaiting("No pude confirmar un MP4 con la duración y el formato solicitados. Conservé el recibo.");
  return {
    path, seconds, sourceSeconds: before ? Number(before.ticks) / before.scale : original.duration,
    width: measured.width, height: measured.height, adjusted,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

export async function prepareCreativeVideo(scope: Scope, workflow: string, task: string,
  source: VideoSource, target: VideoTarget, signal: AbortSignal): Promise<VideoDeliveryReceipt> {
  const ffmpeg = process.env.OPENDUET_BLENDER_FFMPEG;
  if (!ffmpeg || !isAbsolute(ffmpeg) || !await Bun.file(ffmpeg).exists())
    throw new WorkflowWaiting("El video está generado. Falta el procesador local para verificar la duración antes de entregarlo.");
  const destination = creativeVideoPath(scope, workflow, task);
  const parent = dirname(destination);
  await mkdir(parent, { recursive: true });
  const stage = await mkdtemp(join(parent, "verify-"));
  try {
    const input = join(stage, "original.mp4");
    await downloadAvatarMedia(source.url, input, signal, source.provider);
    const { path, ...checked } = await normalizeCreativeVideo(ffmpeg, input, join(stage, "verified.mp4"), target, signal);
    signal.throwIfAborted();
    await rename(path, destination);
    return videoDeliveryReceipt.parse({ ...checked, jobId: source.jobId });
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof WorkflowWaiting) throw error;
    console.warn(JSON.stringify({ type: "creative-video-preparation-failed", name: error instanceof Error ? error.name : "unknown" }));
    throw new WorkflowWaiting("El video ya se generó. Guardé el recibo para reintentar la comprobación local del MP4.");
  } finally {
    await Promise.all(["original.mp4", "verified.mp4"].map(name => rm(join(stage, name), { force: true })));
    await rmdir(stage);
  }
}

export function videoDeliveryText(receipt: VideoDeliveryReceipt, url: string) {
  const description = "MP4 verificado de " + receipt.seconds + " segundos y " + receipt.width + " × " + receipt.height + " píxeles.";
  const change = receipt.adjusted && Math.abs(receipt.sourceSeconds - receipt.seconds) > 0.001
    ? " Ajusté la duración desde " + receipt.sourceSeconds.toFixed(3).replace(".", ",") + " segundos."
    : "";
  return description + change + "\n\n[Ver MP4](" + url + ")";
}
