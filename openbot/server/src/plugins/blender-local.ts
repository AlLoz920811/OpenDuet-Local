import { createHash } from "node:crypto";
import { lstat, mkdir, realpath, stat } from "node:fs/promises";
import { currentApprovalContext } from "@openbot/toolkit/continuation";
import { availableParallelism } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { z } from "zod";
import { downloadArtwork, prepareImage, surfaceProgram, rollProgram } from "./blender-motion";
import { forestProgram } from "./blender-forest";
import type { McpCallResult, McpTool } from "./mcp";

// Host Python is never accepted from a model. Only these bounded scene values
// enter the trusted Blender program; existing/user-supplied .blend files cannot be opened.
// The model and the host use the same fixed lengths. Homogeneous arrays also
// give providers one numeric item schema for every coordinate or color channel.
const vector = z.array(z.number().min(-100).max(100)).length(3);
const positiveVector = z.array(z.number().min(0.01).max(50)).length(3);
const color = z.array(z.number().min(0).max(1)).length(4)
  .describe("RGBA [red, green, blue, alpha], four values from 0 to 1. Use alpha 1 for opaque materials.");
const camera = z.strictObject({ location: vector, target: vector });
const sceneId = z.string().uuid();
export const blenderSchemas = {
  status: z.strictObject({}),
  create_scene: z.strictObject({
    title: z.string().min(1).max(80),
    objects: z
      .array(
        z.strictObject({
          name: z.string().min(1).max(80),
          shape: z.enum(["cube", "sphere", "cylinder", "plane"]),
          location: vector,
          scale: positiveVector,
          color,
          surface: z.enum(["solid","artwork","grass","forest"]).optional().describe("artwork aplica el PNG a una esfera desde Y negativo. grass o forest crean suelo en un plano. forest también crea árboles 3D e iluminación diurna a ambos lados de un claro longitudinal por el centro del plano."),
        }),
      )
      .min(1)
      .max(32),
    referenceUrl: z.string().url().max(450).optional().describe("PNG de arte público. Catálogos admitidos: https://www.pokemon.com/assets/cms2/img/pokedex/full/NNN.png o https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/other/official-artwork/N.png. Usa surface artwork en la esfera y grass en el plano."),
    camera,
    cameraKeyframes: z
      .array(
        z.strictObject({
          frame: z.number().int().min(1).max(240),
          ...camera.shape,
        }),
      )
      .max(16)
      .default([]),
    frames: z.number().int().min(1).max(240).default(60),
    fps: z.number().int().min(12).max(30).default(24),
    width: z.number().int().min(128).max(1280).default(640),
    height: z.number().int().min(128).max(1280).default(360),
  }),
  inspect_scene: z.strictObject({ sceneId }),
  animate_roll: z.strictObject({
    sceneId, objectName: z.string().min(1).max(80), turns: z.number().int().min(1).max(20),
    seconds: z.number().int().min(1).max(10).describe("Duración de la rodadura, excluye la introducción."),
    introOrbitSeconds: z.number().int().min(0).max(8).optional().describe("Introducción opcional. El sujeto permanece quieto y la cámara hace una órbita completa regresando al encuadre inicial antes de rodar. Duración total máxima 240 fotogramas."),
    fps: z.number().int().min(12).max(24),
    followCamera: z.boolean().default(true)
  }),
  render_animation: z.strictObject({ sceneId }),
  verify_animation: z.strictObject({ sceneId, jobId: z.string().uuid() }),
  render_preview: z.strictObject({
    sceneId,
    frame: z.number().int().min(1).max(240).default(1),
  }),
};
const descriptions: Record<keyof typeof blenderSchemas, string> = {
  status:
    "Comprueba instalación local de Blender CLI sin abrir ni modificar el Blender interactivo. No implica que un render haya sido verificado.",
  create_scene:
    "Crea un .blend nuevo desde geometría declarativa y cámara con keyframes. Sólo cubos, esferas, cilindros y planos; sin código ni rutas de host. Admite referenceUrl de catálogo público y materiales artwork y grass. Guarda dentro del workspace aislado del propietario. Devuelve sceneId y ruta .blend.",
  inspect_scene:
    "Inspecciona objetos, cámara y duración de una escena creada por este conector usando su sceneId. No acepta archivos existentes ni rutas arbitrarias.",
  animate_roll: "Anima un objeto redondo con rodadura física, con una órbita de cámara inicial opcional (introOrbitSeconds) mientras el sujeto está estático. seconds indica solo la fase de rodadura. Usar cámara base sin keyframes. Crea una copia, comprueba y devuelve ambas fases.",
  render_animation:
    "Inicia una exportación MP4 en segundo plano para la escena propia indicada. Devuelve un recibo de cola y un enlace de seguimiento. Confirma brevemente el inicio y termina el turno. OpenDuet verificará y entregará el video en el mismo chat cuando esté listo.",
  verify_animation:
    "Verifica de nuevo una exportación terminada de una escena propia. Decodifica todo el MP4 y compara el último fotograma con su referencia. Requiere sceneId y jobId.",
  render_preview:
    "Renderiza un fotograma PNG de una escena propia a una ruta nueva del workspace. Mantiene el .blend original. Devuelve ubicación y tamaño verificables; es una vista previa, no una secuencia de video.",
};
export const BLENDER_TOOLS: McpTool[] = Object.entries(blenderSchemas).map(
  ([name, schema]) => ({
    name,
    description: descriptions[name as keyof typeof blenderSchemas],
    inputSchema: z.toJSONSchema(schema),
  }),
);
export const BLENDER_READ_TOOLS = ["status", "inspect_scene", "verify_animation"];
export const BLENDER_WRITE_TOOLS = ["create_scene", "render_preview", "render_animation", "animate_roll"];
export const listNeedsCredential = false;
export async function listTools() {
  return BLENDER_TOOLS.map((tool) => ({ ...tool }));
}

export type BlenderConfig = {
  ownerId: string;
  blenderPath: string;
  workspace: string;
};
export type BlenderBackend = {
  create(blendPath: string, code: string): Promise<void>;
  execute(blendPath: string, code: string, job?: "animation", deadlineMs?: number): Promise<unknown>;
};
function payloadCode(value: unknown) {
  return `import bpy, json\nfrom mathutils import Vector\np = json.loads(${JSON.stringify(JSON.stringify(value))})\n`;
}
export function sceneProgram(
  scene: z.infer<typeof blenderSchemas.create_scene>,
  blendPath: string,
  artwork?: Awaited<ReturnType<typeof downloadArtwork>>,
) {
  return (
    payloadCode({ ...scene, blendPath, artwork }) +
    `
bpy.ops.object.select_all(action='SELECT')
bpy.ops.object.delete(use_global=False)
scene = bpy.context.scene
scene.render.engine = 'CYCLES'
scene.cycles.device = 'CPU'
scene.cycles.samples = 8
scene.render.resolution_x = p['width']
scene.render.resolution_y = p['height']
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = 'PNG'
scene.render.fps = p['fps']
scene.frame_start = 1
scene.frame_end = p['frames']
scene.world.color = (0.18, 0.18, 0.18)
${prepareImage}
for item in p['objects']:
    shape = item['shape']
    if shape == 'cube': bpy.ops.mesh.primitive_cube_add()
    elif shape == 'sphere': bpy.ops.mesh.primitive_uv_sphere_add(segments=24, ring_count=12)
    elif shape == 'cylinder': bpy.ops.mesh.primitive_cylinder_add(vertices=24)
    else: bpy.ops.mesh.primitive_plane_add(size=2)
    ob = bpy.context.object
    ob.name = item['name']
    ob.location = item['location']
    ob.scale = item['scale']
    mat = bpy.data.materials.new(item['name'] + ' material')
    mat.use_nodes = True
    mat.diffuse_color = item['color']
    shader = mat.node_tree.nodes.get('Principled BSDF')
    shader.inputs['Base Color'].default_value = item['color']
    shader.inputs['Roughness'].default_value = 0.65
    ob.data.materials.append(mat)
    if shape == 'sphere':
        for polygon in ob.data.polygons: polygon.use_smooth = True
${surfaceProgram}
${forestProgram}
bpy.ops.object.camera_add()
cam = bpy.context.object
cam.name = 'Motion Camera'
scene.camera = cam
cam.location = p['camera']['location']
cam.rotation_euler = (Vector(p['camera']['target']) - cam.location).to_track_quat('-Z', 'Y').to_euler()
for key in p['cameraKeyframes']:
    cam.location = key['location']
    cam.rotation_euler = (Vector(key['target']) - cam.location).to_track_quat('-Z', 'Y').to_euler()
    cam.keyframe_insert(data_path='location', frame=key['frame'])
    cam.keyframe_insert(data_path='rotation_euler', frame=key['frame'])
bpy.ops.object.light_add(type='AREA', location=(4, -4, 8))
bpy.context.object.data.energy = 1200
bpy.context.object.data.shape = 'DISK'
bpy.context.object.data.size = 5
scene.frame_set(1)
scene['openduet_title'] = p['title']
bpy.ops.wm.save_as_mainfile(filepath=p['blendPath'])
`
  );
}
const inspectProgram = `import bpy\ns = bpy.context.scene\nresult = {'objects': [{'name': o.name, 'type': o.type, 'location': list(o.location)} for o in s.objects], 'frames': s.frame_end, 'fps': s.render.fps, 'width': s.render.resolution_x, 'height': s.render.resolution_y, 'camera': s.camera.name if s.camera else None}`;

// Reject reparse/symlink escapes even when a model knows another scene UUID.
export async function ownedScenePath(
  config: BlenderConfig,
  id: string,
  create = false,
) {
  sceneId.parse(id);
  if (!isAbsolute(config.workspace))
    throw new Error(
      "El workspace Blender debe ser una ruta absoluta configurada por el propietario.",
    );
  const root = resolve(config.workspace);
  await mkdir(root, { recursive: true });
  if (
    (await lstat(root)).isSymbolicLink() ||
    (await realpath(root)).toLowerCase() !== root.toLowerCase()
  )
    throw new Error(
      "El workspace Blender no puede ser un enlace ni atravesar enlaces.",
    );
  const owner = createHash("sha256")
    .update(config.ownerId)
    .digest("hex")
    .slice(0, 24);
  const ownerRoot = join(root, owner);
  await mkdir(ownerRoot, { recursive: true });
  if ((await lstat(ownerRoot)).isSymbolicLink())
    throw new Error("Workspace Blender no válido.");
  const dir = join(ownerRoot, id);
  if (create) await mkdir(dir); // Exclusive scene IDs; never replace existing project files.
  if (
    (await lstat(dir)).isSymbolicLink() ||
    relative(root, await realpath(dir)).startsWith("..")
  )
    throw new Error("Escena fuera del workspace Blender.");
  const path = join(dir, "scene.blend");
  if (
    !create &&
    (!(await stat(path)).isFile() || (await lstat(path)).isSymbolicLink())
  )
    throw new Error("Escena Blender no válida.");
  return { dir, path };
}

type ExportService = {
  enqueue(config: BlenderConfig, sceneId: string, threadId: string, runId: string): Promise<unknown>;
  verify(config: BlenderConfig, sceneId: string, jobId: string): Promise<unknown>;
};
let exportService: ExportService | undefined;
export function configureBlenderExports(service: ExportService) {
  exportService = service;
}
export function localBlenderConfig(): BlenderConfig {
  return {
    ownerId: process.env.OPENDUET_BLENDER_OWNER_ID ?? "",
    blenderPath: process.env.OPENDUET_BLENDER_PATH ?? "",
    workspace: process.env.OPENDUET_BLENDER_WORKSPACE ?? "",
  };
}

export function createBlenderAdapter(
  config: BlenderConfig,
  backend: BlenderBackend,
) {
  let queue: Promise<unknown> = Promise.resolve();
  async function run(
    connection: { actorId?: string; botId?: string },
    name: string,
    args: Record<string, unknown>,
  ) {
    if (
      !config.ownerId ||
      connection.actorId !== config.ownerId ||
      connection.botId !== "openduet"
    )
      throw new Error(
        "Blender local requiere el propietario configurado y el bot OpenDuet.",
      );
    if (!(name in blenderSchemas))
      throw new Error("Herramienta Blender fuera del alcance autorizado.");
    if (name === "status") {
      blenderSchemas.status.parse(args);
      const available = await stat(config.blenderPath)
        .then((s) => s.isFile())
        .catch(() => false);
      return {
        configured: available,
        blenderAvailable: available,
        transport: "local-cli",
        interactiveSceneAccess: false,
        arbitraryPython: false,
      };
    }
    if (name === "create_scene") {
      const input = blenderSchemas.create_scene.parse(args);
      if (input.cameraKeyframes.some((key) => key.frame > input.frames))
        throw new Error(
          "Los keyframes deben estar dentro de la duración de la escena.",
        );
      const id = crypto.randomUUID();
      if (new Set(input.objects.map(item => item.name)).size !== input.objects.length)
        throw new Error("Los nombres de los objetos deben ser únicos.");
      if (input.objects.some(o => o.surface === "artwork") !== Boolean(input.referenceUrl))
        throw new Error("La superficie artwork requiere referenceUrl y la imagen debe usarse en un objeto.");
      const { path, dir } = await ownedScenePath(config, id, true);
      const artwork = input.referenceUrl ? await downloadArtwork(input.referenceUrl, dir) : undefined;
      await backend.create(path, sceneProgram(input, path, artwork));
      const file = await stat(path);
      if (file.size < 100)
        throw new Error("Blender no produjo un archivo de escena verificable.");
      return {
        sceneId: id,
        blendPath: path,
        bytes: file.size,
        frames: input.frames,
        fps: input.fps,
        width: input.width,
        height: input.height,
        ...(input.objects.some(o => o.surface === "forest") ? {environment:"modeled_forest", scenery:"trees, branches, canopies, understory and directional daylight"} : {}),
        ...(artwork ? { artwork, objects: input.objects.map(o => ({name:o.name, surface:o.surface})) } : {}),
      };
    }
    if (name === "animate_roll") {
      const input = blenderSchemas.animate_roll.parse(args);
      if (((input.introOrbitSeconds ?? 0) + input.seconds) * input.fps > 240)
        throw new Error("La introducción y la rodadura juntas superan el límite de 240 fotogramas.");
      const source = await ownedScenePath(config, input.sceneId);
      const id = crypto.randomUUID();
      const dest = await ownedScenePath(config, id, true);
      const motion = await backend.execute(source.path, rollProgram(input, dest.path));
      if ((await stat(dest.path)).size < 100) throw new Error("La escena animada está incompleta.");
      return { sceneId:id, sourceSceneId:input.sceneId, blendPath:dest.path, motion };
    }
    if (name === "inspect_scene") {
      const input = blenderSchemas.inspect_scene.parse(args);
      const { path } = await ownedScenePath(config, input.sceneId);
      return {
        sceneId: input.sceneId,
        scene: await backend.execute(path, inspectProgram),
      };
    }
    if (name === "render_animation" || name === "verify_animation") {
      if (!exportService) throw new Error("Servicio de exportación no disponible.");
      if (name === "verify_animation") {
        const { sceneId, jobId } = blenderSchemas.verify_animation.parse(args);
        return exportService.verify(config, sceneId, jobId);
      }
      const { sceneId } = blenderSchemas.render_animation.parse(args);
      const context = currentApprovalContext();
      if (!context?.threadId || !context.runId) throw new Error("La exportación necesita un chat de destino.");
      return exportService.enqueue(config, sceneId, context.threadId, context.runId);
    }
    const input = blenderSchemas.render_preview.parse(args);
    const { path, dir } = await ownedScenePath(config, input.sceneId);
    const output = join(
      dir,
      `preview-${input.frame}-${crypto.randomUUID()}.png`,
    );
    const result = await backend.execute(
      path,
      payloadCode({ frame: input.frame, output }) +
        `
s = bpy.context.scene
if p['frame'] > s.frame_end: raise ValueError('Frame fuera de la duración')
s.frame_set(p['frame'])
s.render.filepath = p['output']
bpy.ops.render.render(write_still=True)
result = {'frame': s.frame_current, 'width': s.render.resolution_x, 'height': s.render.resolution_y}
`,
    );
    const file = await stat(output);
    if (file.size < 100)
      throw new Error("Blender no produjo una imagen verificable.");
    return {
      sceneId: input.sceneId,
      imagePath: output,
      bytes: file.size,
      render: result,
    };
  }
  return {
    async call(
      connection: { actorId?: string; botId?: string },
      name: string,
      args: Record<string, unknown>,
    ): Promise<McpCallResult> {
      const pending = queue.then(() => run(connection, name, args));
      queue = pending.catch(() => {});
      try {
        return {
          text: JSON.stringify(await pending),
          isError: false,
          truncated: false,
        };
      } catch (error) {
        return {
          text: error instanceof Error ? error.message : "Blender local falló.",
          isError: true,
          truncated: false,
        };
      }
    },
  };
}

function childEnvironment() {
  return Object.fromEntries(
    [
      "PATH",
      "SystemRoot",
      "USERPROFILE",
      "LOCALAPPDATA",
      "APPDATA",
      "TEMP",
      "TMP",
      "ComSpec",
      "WINDIR",
      "HOMEDRIVE",
      "HOMEPATH",
      "PROGRAMDATA",
    ].flatMap((key) => {
      const value = process.env[key];
      return value ? [[key, value]] : [];
    }),
  );
}
export function createLocalBlenderBackend(
  config: BlenderConfig,
): BlenderBackend {
  async function run(blendPath: string, code: string, openExisting: boolean, job?: "animation", deadlineMs?: number) {
    const marker = "__OPENDUET_BLENDER_RESULT__";
    const timeoutMs = Math.min(deadlineMs ?? 180_000, job === "animation" ? 180_000 : 120_000);
    if (timeoutMs <= 0) throw new Error("Se agotó el tiempo disponible para el lote.");
    const threads = job === "animation" ? Math.min(8, availableParallelism()) : 2;
    const child = Bun.spawn(
      [
        config.blenderPath,
        "--background",
        "--factory-startup",
        "--disable-autoexec",
        "--threads",
        String(threads),
        ...(openExisting ? [blendPath] : []),
        "--python-exit-code",
        "1",
        "--python-expr",
        `${code}\nimport json\nprint('${marker}' + json.dumps(globals().get('result', {})))`,
      ],
      {
        cwd: resolve(blendPath, ".."),
        env: childEnvironment(),
        stdout: "pipe",
        stderr: "ignore",
      },
    );
    let expired = false;
    // The direct child is Blender itself, not a uv/Python intermediary: timeout
    // terminates the render process and cannot strand it behind a closed MCP client.
    const timer = setTimeout(() => {
      expired = true;
      child.kill();
    }, timeoutMs);
    try {
      const [out, exit] = await Promise.all([
        new Response(child.stdout).text(),
        child.exited,
      ]);
      if (expired)
        throw new Error(
          `Blender excedió el límite de ${timeoutMs / 1000} segundos.`,
        );
      if (exit !== 0)
        throw new Error(
          "Blender no completó la operación de la escena aislada.",
        );
      const line = out.split(/\r?\n/).find((value) => value.startsWith(marker));
      if (!line)
        throw new Error("Blender no devolvió un resultado verificable.");
      return JSON.parse(line.slice(marker.length));
    } finally {
      clearTimeout(timer);
    }
  }
  return {
    async create(blendPath, code) {
      await run(blendPath, code, false);
    },
    async execute(blendPath, code, job, deadlineMs) {
      return run(blendPath, code, true, job, deadlineMs);
    },
  };
}

let adapter: ReturnType<typeof createBlenderAdapter> | undefined;
export async function callTool(
  connection: { actorId?: string; botId?: string },
  name: string,
  args: Record<string, unknown>,
): Promise<McpCallResult> {
  const config = localBlenderConfig();
  if (
    process.platform !== "win32" ||
    Object.values(config).some((value) => !value)
  )
    return {
      text: "Blender local no está configurado: requiere host Windows, propietario, ejecutables y workspace dedicados.",
      isError: true,
      truncated: false,
    };
  adapter ??= createBlenderAdapter(config, createLocalBlenderBackend(config));
  return adapter.call(connection, name, args);
}
