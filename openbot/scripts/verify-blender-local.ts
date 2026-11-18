import {
  type BlenderConfig,
  createBlenderAdapter,
  createLocalBlenderBackend,
} from "../server/src/plugins/blender-local";

// Explicit arguments keep this smoke test independent of production credentials.
// The second argument must be a dedicated verification workspace, never an existing project.
const [blenderPath, workspace, resumeId] = process.argv.slice(2);
if (!blenderPath || !workspace) {
  throw new Error(
    "Usage: bun scripts/verify-blender-local.ts <blender.exe> <verification workspace> [existing verification sceneId]",
  );
}
const config: BlenderConfig = {
  blenderPath,
  workspace,
  ownerId: "blender-verification",
};
const adapter = createBlenderAdapter(config, createLocalBlenderBackend(config));
const actor = { actorId: config.ownerId, botId: "openduet" };
async function call(name: string, args: Record<string, unknown>) {
  const started = Date.now();
  console.error(`Blender verification: ${name}`);
  const response = await adapter.call(actor, name, args);
  console.error(`Blender verification: ${name} ${Date.now() - started}ms`);
  if (response.isError) throw new Error(response.text);
  return JSON.parse(response.text);
}
const status = await call("status", {});
if (!status.configured)
  throw new Error("Blender CLI installation is unavailable.");
const scene = resumeId
  ? { sceneId: resumeId }
  : await call("create_scene", {
      title: "OpenDuet isolated Blender verification",
      objects: [
        {
          name: "Green sphere",
          shape: "sphere",
          location: [0, 0, 1.3],
          scale: [1, 1, 1],
          color: [0.08, 0.5, 0.22, 1],
        },
        {
          name: "Ground",
          shape: "plane",
          location: [0, 0, 0],
          scale: [4, 4, 1],
          color: [0.4, 0.43, 0.4, 1],
        },
      ],
      camera: { location: [5, -7, 4], target: [0, 0, 1] },
      cameraKeyframes: [
        { frame: 1, location: [5, -7, 4], target: [0, 0, 1] },
        { frame: 24, location: [-5, -7, 4], target: [0, 0, 1] },
      ],
      frames: 24,
      fps: 24,
      width: 320,
      height: 180,
    });
const inspection = await call("inspect_scene", { sceneId: scene.sceneId });
const preview = await call("render_preview", {
  sceneId: scene.sceneId,
  frame: 12,
});
console.log(JSON.stringify({ status, scene, inspection, preview }, null, 2));
