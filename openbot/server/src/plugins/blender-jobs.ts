import { lstat } from "node:fs/promises";
import { join } from "node:path";
import type { WorkQueue } from "../work/queue";
import {
  localBlenderConfig,
  ownedScenePath,
  type BlenderConfig,
} from "./blender-local";
import {
  exportBudgetMs,
  exportJobId,
  exportLeaseMs,
  exportLink,
  exportPaths,
  fileHash,
  payloadSchema,
  processExport,
  readExportState,
  registerQueued,
  verifyExport,
  type ExportRequest,
} from "./blender-export";

const kind = "blender_export";
export function createBlenderJobs(deps: {
  queue: WorkQueue;
  owner: string;
  channelFor: (
    actorId: string,
    threadId: string,
  ) => Promise<string | undefined>;
  deliver: (
    request: ExportRequest,
    channel: string,
    text: string,
  ) => Promise<void>;
}) {
  return {
    async enqueue(
      config: BlenderConfig,
      sceneId: string,
      threadId: string,
      runId: string,
    ) {
      if (!(await deps.channelFor(config.ownerId, threadId)))
        throw new Error("El chat no pertenece al propietario de la escena.");
      const { path } = await ownedScenePath(config, sceneId);
      const fingerprint = await fileHash(path);
      const jobId = exportJobId(config.ownerId, threadId, runId, sceneId);
      const prefix = exportJobId(config.ownerId, threadId, runId) + ":";
      const payload = payloadSchema.parse({
        actorId: config.ownerId,
        botId: "openduet",
        threadId,
        sceneId,
        jobId,
        fingerprint,
      });
      const offered = await deps.queue.offer({
        kind,
        key: prefix + jobId,
        payload,
        atMost: { keyPrefix: prefix, max: 3 },
      });
      if (offered === "refused")
        throw new Error("Esta solicitud alcanzó su límite de tres escenas.");
      await registerQueued(config, payload);
      return {
        jobId,
        status: "queued",
        statusUrl: exportLink(sceneId, jobId),
        budgetMinutes: exportBudgetMs / 60000,
        message:
          "La exportación está en cola. El agente entregará el MP4 y su verificación en este chat.",
      };
    },
    async verify(config: BlenderConfig, sceneId: string, jobId: string) {
      const p = await exportPaths(config, sceneId, jobId);
      const state = await readExportState(p.state);
      if (state?.phase !== "verified" || !state.scene || !state.verdict)
        throw new Error("La exportación todavía no tiene un video verificado.");
      const ffmpeg = process.env.OPENDUET_BLENDER_FFMPEG;
      if (!ffmpeg) throw new Error("FFmpeg no está configurado.");
      const verdict = await verifyExport(
        ffmpeg,
        p,
        p.video,
        state.scene,
        () => 90_000,
      );
      if (verdict.sha256 !== state.verdict.sha256)
        throw new Error("La huella del video ha cambiado.");
      return {
        jobId,
        ...verdict,
        url: exportLink(sceneId, jobId) + "/video.mp4",
      };
    },
    async tick() {
      const [item] = await deps.queue.claim({
        kind,
        owner: deps.owner,
        leaseMs: exportLeaseMs,
        limit: 1,
        serialBy: "actorId",
        maxAttempts: 100,
      });
      if (!item) return;
      const claim = { kind, key: item.key, owner: deps.owner };
      const renew = () =>
        deps.queue.renew({ ...claim, leaseMs: exportLeaseMs });
      try {
        const job = payloadSchema.parse(item.payload);
        const cfg = localBlenderConfig();
        const channel = await deps.channelFor(job.actorId, job.threadId);
        if (!channel || cfg.ownerId !== job.actorId) {
          await deps.queue.finish(claim);
          return;
        }
        const state = await processExport(cfg, job, renew);
        if (!(await renew())) return;
        const v = state.verdict;
        const url = exportLink(job.sceneId, job.jobId) + "/video.mp4";
        const text =
          state.phase === "verified" && v
            ? "Terminé la exportación. [Abrir el MP4](" +
              url +
              ").\n\nVerifiqué el video completo: " +
              v.frames +
              " fotogramas, " +
              Number(v.seconds.toFixed(3)) +
              " segundos, " +
              v.fps +
              " fps y " +
              v.width +
              " × " +
              v.height +
              " píxeles. Comparé el último fotograma con su referencia PNG."
            : "No pude completar la exportación. " +
              (state.error ?? "Falló la verificación del video.");
        await deps.deliver(job, channel, text);
        await deps.queue.finish(claim);
      } catch (e) {
        await deps.queue.release({
          ...claim,
          delayMs: Math.min(60_000, 3000 * item.attempts),
          reason: (e instanceof Error ? e.message : String(e)).slice(0, 300),
        });
        throw e;
      }
    },
  };
}
export async function serveBlenderPreview(actorId: string, sceneId: string, filename: string) {
  const config = localBlenderConfig();
  if (config.ownerId !== actorId || !/^preview-\d+-[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}\.png$/i.test(filename))
    return new Response(null,{status:404});
  try {
    const {dir} = await ownedScenePath(config,sceneId);
    const path = join(dir,filename);
    if (!(await lstat(path)).isFile()) return new Response(null,{status:404});
    return new Response(Bun.file(path),{headers:{"Content-Type":"image/png","Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
  } catch { return new Response(null,{status:404}); }
}
export async function serveBlenderExport(
  actorId: string,
  sceneId: string,
  jobId: string,
  video: boolean,
  range: string | null,
) {
  const cfg = localBlenderConfig();
  if (!cfg.ownerId || cfg.ownerId !== actorId)
    return new Response(null, { status: 404 });
  try {
    const paths = await exportPaths(cfg, sceneId, jobId);
    const state = await readExportState(paths.state);
    if (!state || state.jobId !== jobId)
      return new Response(null, { status: 404 });
    if (!video)
      return Response.json(
        {
          status: state.phase,
          completedFrames: Object.keys(state.frames).length,
          totalFrames: state.scene
            ? state.scene.last - state.scene.first + 1
            : null,
          error: state.error,
          verification: state.verdict,
        },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    if (state.phase !== "verified" || !state.verdict)
      return new Response(null, { status: 404 });
    const st = await lstat(paths.video);
    if (!st.isFile() || st.size !== state.verdict.bytes)
      return new Response(null, { status: 404 });
    const headers = new Headers({
      "Content-Type": "video/mp4",
      "Content-Disposition": "inline; filename=animacion.mp4",
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    });
    const file = Bun.file(paths.video);
    if (!range) {
      headers.set("Content-Length", String(st.size));
      return new Response(file, { headers });
    }
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    const start = m?.[1] ? Number(m[1]) : Math.max(0, st.size - Number(m?.[2]));
    const end =
      m?.[1] && m[2] ? Math.min(st.size - 1, Number(m[2])) : st.size - 1;
    if (
      !m ||
      (!m[1] && !m[2]) ||
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start > end ||
      start >= st.size
    )
      return new Response(null, {
        status: 416,
        headers: { "Content-Range": "bytes */" + st.size },
      });
    headers.set("Content-Range", "bytes " + start + "-" + end + "/" + st.size);
    headers.set("Content-Length", String(end - start + 1));
    return new Response(file.slice(start, end + 1), { status: 206, headers });
  } catch (e) {
    if (
      (e as NodeJS.ErrnoException).code === "ENOENT" ||
      (e instanceof Error && e.name === "ZodError")
    )
      return new Response(null, { status: 404 });
    throw e;
  }
}
