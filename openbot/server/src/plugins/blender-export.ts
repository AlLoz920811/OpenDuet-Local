import { createHash } from "node:crypto";
import {
  link,
  lstat,
  mkdir,
  readFile,
  rename,
  stat,
  writeFile,
  readdir,
  unlink,
} from "node:fs/promises";
import { join, isAbsolute } from "node:path";
import { z } from "zod";
import {
  ownedScenePath,
  createLocalBlenderBackend,
  type BlenderConfig,
} from "./blender-local";

const uuid = z.string().uuid();
const HASH = /^[a-f0-9]{64}$/;
const FRAME_LIMIT = 240;
const BATCH = 8;
const FRAME_BYTES_LIMIT = 768 * 1024 * 1024;
export const exportBudgetMs = 45 * 60_000;
export const exportLeaseMs = 5 * 60_000;
export const payloadSchema = z.object({
  actorId: z.string().min(1),
  botId: z.literal("openduet"),
  threadId: z.string().min(1),
  sceneId: uuid,
  jobId: uuid,
  fingerprint: z.string().regex(HASH),
});
export type ExportRequest = z.infer<typeof payloadSchema>;
type Scene = {
  first: number;
  last: number;
  width: number;
  height: number;
  fps: number;
  base: number;
};
export type Verdict = {
  frames: number;
  fps: number;
  seconds: number;
  width: number;
  height: number;
  codec: string;
  reference: string;
  lastFrameError: number;
  bytes: number;
  sha256: string;
};
type State = {
  jobId: string;
  fingerprint: string;
  started: number;
  phase: "queued" | "rendering" | "encoding" | "verified" | "failed";
  frames: Record<string, string>;
  scene?: Scene;
  verdict?: Verdict;
  error?: string;
};
export const exportLink = (scene: string, job: string) =>
  "/api/blender/exports/" + scene + "/" + job;
export function exportJobId(...parts: string[]) {
  const b = createHash("sha256").update(JSON.stringify(parts)).digest();
  b[6] = (b[6]! & 15) | 80;
  b[8] = (b[8]! & 63) | 128;
  const h = b.toString("hex");
  return [
    h.slice(0, 8),
    h.slice(8, 12),
    h.slice(12, 16),
    h.slice(16, 20),
    h.slice(20, 32),
  ].join("-");
}
export const fileHash = async (path: string) => {
  const hash = createHash("sha256");
  for await (const data of Bun.file(path).stream()) hash.update(data);
  return hash.digest("hex");
};
export async function exportPaths(
  config: BlenderConfig,
  sceneId: string,
  jobId: string,
  create = false,
) {
  const { dir, path } = await ownedScenePath(config, sceneId);
  const work = join(dir, "export-" + uuid.parse(jobId));
  if (create) await mkdir(work, { recursive: true });
  const checked = await lstat(work);
  if (!checked.isDirectory() || checked.isSymbolicLink())
    throw new Error("Directorio de exportación no válido.");
  return {
    work,
    source: path,
    dir,
    state: join(work, "estado.json"),
    video: join(work, "animacion.mp4"),
  };
}
type Paths = Awaited<ReturnType<typeof exportPaths>>;
const numberName = (n: number) =>
  "frame-" + String(n).padStart(4, "0") + ".png";
export async function readExportState(
  path: string,
): Promise<State | undefined> {
  try {
    if ((await lstat(path)).isSymbolicLink())
      throw new Error("Registro enlazado.");
    return JSON.parse(await readFile(path, "utf8")) as State;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
    throw e;
  }
}
async function save(path: string, s: State) {
  const tmp = path + "." + crypto.randomUUID() + ".tmp";
  await writeFile(tmp, JSON.stringify(s), { flag: "wx" });
  await rename(tmp, path);
}
export async function registerQueued(
  config: BlenderConfig,
  job: ExportRequest,
) {
  const paths = await exportPaths(config, job.sceneId, job.jobId, true);
  const tmp = paths.state + "." + crypto.randomUUID() + ".tmp";
  await writeFile(
    tmp,
    JSON.stringify({
      jobId: job.jobId,
      fingerprint: job.fingerprint,
      started: 0,
      phase: "queued",
      frames: {},
    } satisfies State),
    { flag: "wx" },
  );
  try {
    await link(tmp, paths.state);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  } finally {
    await unlink(tmp);
  }
}
export async function media(ffmpeg: string, args: string[], timeout: number) {
  if (timeout <= 0) throw new Error("Se agotó el presupuesto de exportación.");
  const p = Bun.spawn([ffmpeg, "-nostdin", "-hide_banner", ...args], {
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const timer = setTimeout(() => p.kill(), timeout);
  try {
    const [out, err, code] = await Promise.all([
      new Response(p.stdout).arrayBuffer(),
      new Response(p.stderr).text(),
      p.exited,
    ]);
    if (code !== 0)
      throw new Error(
        "El procesador de video falló: " +
          err.trim().split(/\r?\n/).slice(-2).join(" ").slice(-300),
      );
    return { out: Buffer.from(out), err };
  } finally {
    clearTimeout(timer);
  }
}
function checkedScene(raw: unknown): Scene {
  return z
    .object({
      first: z.number().int().min(1),
      last: z.number().int().max(FRAME_LIMIT),
      width: z.number().int().positive().max(1280),
      height: z.number().int().positive().max(1280),
      fps: z.number().int().positive().max(30),
      base: z.number().positive(),
    })
    .refine(
      (s) =>
        s.last >= s.first &&
        s.fps / s.base <= 30 &&
        s.width % 2 === 0 &&
        s.height % 2 === 0,
      "Dimensiones o intervalo incompatibles con H.264.",
    )
    .parse(raw);
}
export async function verifyExport(
  ffmpeg: string,
  paths: Paths,
  path: string,
  s: Scene,
  timeout: () => number,
): Promise<Verdict> {
  const count = s.last - s.first + 1,
    rate = s.fps / s.base;
  const decoded = await media(
    ffmpeg,
    [
      "-v",
      "info",
      "-xerror",
      "-i",
      path,
      "-map",
      "0:v:0",
      "-an",
      "-fps_mode",
      "passthrough",
      "-f",
      "framemd5",
      "-",
    ],
    timeout(),
  );
  const table = decoded.out.toString(),
    rows = table
      .split(/\r?\n/)
      .filter((l) => /^\s*0,/.test(l))
      .map((l) => l.split(",").map((x) => x.trim()));
  const tb = table.match(/#tb 0:\s*(\d+)\/(\d+)/);
  const stream = decoded.err
    .split(/\r?\n/)
    .find((l) => l.includes("Video: h264"));
  if (
    !stream ||
    !new RegExp("\\b" + s.width + "x" + s.height + "\\b").test(stream) ||
    !tb ||
    rows.length !== count ||
    Math.abs(Number(tb[1]) / Number(tb[2]) - 1 / rate) > 0.00001 ||
    rows.some((r, i) => Number(r[2]) !== i || Number(r[3]) !== 1)
  )
    throw new Error(
      "El video no pasó la comprobación de códec, resolución, tiempos y fotogramas.",
    );
  const candidates = (await readdir(paths.dir, { withFileTypes: true })).filter(
    (f) =>
      f.isFile() &&
      new RegExp("^preview-" + s.last + "-[0-9a-f-]{36}\\.png$").test(f.name),
  );
  // A preview of the last frame, when present, is independent of this encoding.
  const reference = candidates.sort((a, b) => a.name.localeCompare(b.name))[0];
  const ref = reference
    ? join(paths.dir, reference.name)
    : join(paths.work, numberName(s.last));
  const rgbArgs = [
    "-frames:v",
    "1",
    "-pix_fmt",
    "rgb24",
    "-f",
    "rawvideo",
    "-",
  ];
  const videoRgb = (
    await media(
      ffmpeg,
      [
        "-v",
        "error",
        "-xerror",
        "-i",
        path,
        "-vf",
        "select=eq(n\\," + (count - 1) + ")",
        ...rgbArgs,
      ],
      timeout(),
    )
  ).out;
  const refRgb = (
    await media(
      ffmpeg,
      ["-v", "error", "-xerror", "-i", ref, ...rgbArgs],
      timeout(),
    )
  ).out;
  if (
    refRgb.length !== s.width * s.height * 3 ||
    videoRgb.length !== refRgb.length
  )
    throw new Error("El fotograma de referencia no coincide en tamaño.");
  const sum = [0, 0, 0];
  for (let i = 0; i < videoRgb.length; i++)
    sum[i % 3]! += Math.abs(videoRgb[i]! - refRgb[i]!);
  const error = Math.max(...sum) / (s.width * s.height);
  if (error > 8)
    throw new Error("El último fotograma no coincide con la referencia PNG.");
  return {
    frames: count,
    fps: rate,
    seconds: count / rate,
    width: s.width,
    height: s.height,
    codec: "H.264",
    reference: reference?.name ?? numberName(s.last),
    lastFrameError: error,
    bytes: (await stat(path)).size,
    sha256: await fileHash(path),
  };
}
// Submit only fixed server code to Blender. A completed frame becomes visible by atomic rename.
function batchProgram(work: string, frames: number[]) {
  return (
    "import bpy, os, json\np = json.loads(" +
    JSON.stringify(JSON.stringify({ work, frames })) +
    ")\n" +
    `
import hashlib
s=bpy.context.scene
r=s.render
if hasattr(r.image_settings,'media_type'): r.image_settings.media_type='IMAGE'
r.image_settings.file_format='PNG'
r.use_file_extension=True
r.use_persistent_data=True
for n in p['frames']:
    name=os.path.join(p['work'],'frame-%04d.png'%n)
    marker=name+'.sha256'
    if os.path.isfile(marker) and os.path.isfile(name):
        with open(marker) as m, open(name,'rb') as f:
            if hashlib.sha256(f.read()).hexdigest()==m.read(): continue
    s.frame_set(n)
    r.filepath=name+'.part.png'
    if 'FINISHED' not in bpy.ops.render.render(write_still=True): raise RuntimeError('Fotograma incompleto')
    os.replace(r.filepath,name)
    with open(name,'rb') as f, open(marker+'.part','w') as m: m.write(hashlib.sha256(f.read()).hexdigest())
    os.replace(marker+'.part',marker)
result={'attempted':p['frames']}
`
  );
}
export async function processExport(
  config: BlenderConfig,
  job: ExportRequest,
  renew: () => Promise<boolean>,
) {
  const paths = await exportPaths(config, job.sceneId, job.jobId, true);
  const state =
    (await readExportState(paths.state)) ??
    ({
      jobId: job.jobId,
      fingerprint: job.fingerprint,
      started: Date.now(),
      phase: "rendering",
      frames: {},
    } as State);
  if (state.jobId !== job.jobId || state.fingerprint !== job.fingerprint)
    throw new Error("El registro de exportación no corresponde al trabajo.");
  if (state.phase === "failed" || state.phase === "verified") return state;
  if (state.phase === "queued") {
    state.phase = "rendering";
    state.started = Date.now();
  }
  const limit = () =>
    Math.min(180_000, state.started + exportBudgetMs - Date.now());
  const lease = async () => {
    if (!(await renew())) throw new Error("LEASE_LOST");
  };
  const guard = async () => {
    await lease();
    if (limit() <= 0)
      throw new Error("La exportación agotó sus 45 minutos de presupuesto.");
  };
  const backend = createLocalBlenderBackend(config);
  try {
    await guard();
    await save(paths.state, state);
    if ((await fileHash(paths.source)) !== job.fingerprint)
      throw new Error("La escena cambió desde la solicitud.");
    const ffmpeg = process.env.OPENDUET_BLENDER_FFMPEG;
    if (!ffmpeg || !isAbsolute(ffmpeg) || !(await stat(ffmpeg)).isFile())
      throw new Error("Falta configurar el ejecutable de FFmpeg.");
    const inspect =
      "import bpy\ns=bpy.context.scene\nr=s.render\nif not s.camera: raise ValueError('Se necesita una cámara')\nresult=dict(first=s.frame_start,last=s.frame_end,width=r.resolution_x*r.resolution_percentage//100,height=r.resolution_y*r.resolution_percentage//100,fps=r.fps,base=r.fps_base)";
    const scene = checkedScene(await backend.execute(paths.source, inspect));
    state.scene = scene;
    // If the service stopped between publishing the video and saving its verdict,
    // verify the existing artifact instead of encoding the same sequence twice.
    if (
      state.phase === "encoding" &&
      (await lstat(paths.video).catch(() => null))?.isFile()
    ) {
      state.verdict = await verifyExport(
        ffmpeg,
        paths,
        paths.video,
        scene,
        limit,
      );
      state.phase = "verified";
      await save(paths.state, state);
      return state;
    }
    const missing: number[] = [];
    let totalBytes = 0;
    for (let i = scene.first; i <= scene.last; i++) {
      const name = numberName(i),
        file = join(paths.work, name),
        digest = state.frames[i];
      if (digest && HASH.test(digest)) {
        const st = await lstat(file).catch((e: NodeJS.ErrnoException) => {
          if (e.code !== "ENOENT") throw e;
          return null;
        });
        if (st?.isFile() && (await fileHash(file)) === digest) {
          totalBytes += st.size;
          continue;
        }
      }
      delete state.frames[i];
      missing.push(i);
    }
    state.phase = "rendering";
    await save(paths.state, state);
    while (missing.length) {
      const batch = missing.splice(0, BATCH);
      for (let attempt = 0; ; attempt++) {
        await guard();
        const pending = batch.filter((n) => !state.frames[n]);
        if (!pending.length) break;
        let failure: unknown;
        try {
          await backend.execute(
            paths.source,
            batchProgram(paths.work, pending),
            "animation",
            limit(),
          );
        } catch (e) {
          failure = e;
        }
        await guard();
        for (const n of pending) {
          const frame = join(paths.work, numberName(n)),
            marker = frame + ".sha256";
          const marked = await readFile(marker, "utf8").catch(() => "");
          if (!HASH.test(marked)) continue;
          if (
            !(await lstat(frame)).isFile() ||
            (await fileHash(frame)) !== marked
          )
            continue;
          state.frames[n] = marked;
          totalBytes += (await stat(frame)).size;
        }
        await save(paths.state, state);
        if (totalBytes > FRAME_BYTES_LIMIT)
          throw new Error(
            "Se excedió el presupuesto de almacenamiento de fotogramas.",
          );
        if (batch.every((n) => state.frames[n])) break;
        if (attempt >= 2)
          throw failure ?? new Error("Quedaron fotogramas incompletos.");
      }
    }
    await guard();
    if ((await fileHash(paths.source)) !== job.fingerprint)
      throw new Error("La escena cambió durante el render.");
    state.phase = "encoding";
    await save(paths.state, state);
    const temporary = join(paths.work, "video-" + crypto.randomUUID() + ".mp4");
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          await guard();
          await media(
            ffmpeg,
            [
              "-v",
              "error",
              "-y",
              "-framerate",
              String(scene.fps / scene.base),
              "-start_number",
              String(scene.first),
              "-i",
              join(paths.work, "frame-%04d.png"),
              "-frames:v",
              String(scene.last - scene.first + 1),
              "-c:v",
              "libx264",
              "-threads",
              "4",
              "-crf",
              "18",
              "-pix_fmt",
              "yuv420p",
              "-movflags",
              "+faststart",
              temporary,
            ],
            limit(),
          );
          state.verdict = await verifyExport(
            ffmpeg,
            paths,
            temporary,
            scene,
            limit,
          );
          break;
        } catch (e) {
          if (
            attempt >= 1 ||
            (e instanceof Error && e.message === "LEASE_LOST")
          )
            throw e;
        }
      }
      await guard();
      await rename(temporary, paths.video);
      state.phase = "verified";
      await save(paths.state, state);
    } finally {
      await unlink(temporary).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== "ENOENT") throw e;
      });
    }
    // Verified outputs are durable; reclaim the much larger, reproducible frame cache.
    for (let n = scene.first; n < scene.last; n++)
      for (const suffix of ["", ".sha256"])
        await unlink(join(paths.work, numberName(n) + suffix)).catch(() => {});
    return state;
  } catch (e) {
    await lease();
    state.phase = "failed";
    state.error = e instanceof Error ? e.message : "Falló la exportación.";
    await save(paths.state, state);
    return state;
  }
}
