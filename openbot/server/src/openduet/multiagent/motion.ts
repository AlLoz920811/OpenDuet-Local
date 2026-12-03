import type { HeadlessTool } from "@openbot/toolkit/headless-tools";
import { openDuetModels } from "../model-selection";
import { createAssignedSkillTools, type SpecialistSkill } from "./specialist-skills";

export function assignedBlenderStage(role: string, tools?: readonly string[] | null) {
  if (role === "tecnico_render" && tools?.length === 1 && tools[0] === "mcp__blender-local__verify_animation") return "verify_animation";
  const stage = role === "modelador" ? "create_scene" : role === "animador" ? "animate_roll" :
    role === "tecnico_render" ? "render_animation" : undefined;
  return stage && tools?.length === 1 && tools[0] === "mcp__blender-local__" + stage ? stage : undefined;
}

export const motionTeamName = "Motion Creative";

export const motionRoles = [
  "director",
  "guionista",
  "artista",
  "modelador",
  "animador",
  "tecnico_render",
  "optimizador",
  "programador",
  "disenador",
  "auditor",
  "publicador",
  "auxiliar",
] as const;
export type MotionRole = (typeof motionRoles)[number];

const waveVideo = ["list_models", "get_model_schema", "get_price", "get_prediction", "create_upload", "generate_video"];
const waveImage = ["list_models", "get_model_schema", "get_price", "get_prediction", "create_upload", "generate_image"];
const waveApi = ["get_model_schema", "api_quote", "api_result", "api_create_upload"];
const waveRefs = (names: readonly string[]) => names.map((name) => "wavespeed/" + name);
export const motionProviderTools: Record<MotionRole, readonly string[]> = {
  director: waveRefs(waveVideo),
  guionista: ["elevenlabs-cli/list_voices", "elevenlabs-cli/list_models", "elevenlabs-cli/text_to_dialogue"],
  artista: waveRefs(waveImage),
  modelador: waveRefs(waveImage),
  animador: waveRefs([...waveApi, "api_generate_avatar"]),
  tecnico_render: waveRefs([...waveApi, "api_extend_video"]),
  optimizador: waveRefs([...waveVideo, "list_predictions"]),
  programador: waveRefs(waveVideo),
  disenador: waveRefs(waveImage),
  auditor: waveRefs([...waveApi, "api_edit_video"]),
  publicador: waveRefs(["get_model_schema", "api_quote", "api_result", "api_generate_clip"]),
  auxiliar: waveRefs(["list_models", "get_model_schema", "get_price", "run_model", "get_prediction", "list_predictions"]),
};
/** Preparation, implementation and verification share a bounded persisted budget. */
export function specialistStepBudget(role: string): number {
  switch (role) {
    case "artista":
      return 24;
    case "animador":
      // Reference imports and video metadata precede the quote, submission and
      // asynchronous status checks and bounded repair; persisted steps never reset.
      return 64;
    case "programador":
      return 20;
    case "optimizador":
    case "auditor":
      return 16;
    case "publicador":
      return 12;
    case "director":
      return 10;
    case "guionista":
      // Reserve one response for the script after the last batch of source reads.
      return 9;
    default:
      return 8;
  }
}
/** Curated media operations only; grants and the normal connector gateway still apply. */
export const motionHiggsfieldReadOperations = [
  "balance",
  "get_preferences",
  "models_explore",
  "job_status",
  "jobs_wait",
  "show_generation_by_ids",
  "job_display",
  "show_medias",
] as const;
export const motionCreativeOperations = {
  artista: ["upscale_image", "outpaint_image", "remove_background", "generate_image_batch"],
  animador: ["reframe", "motion_control", "generate_audio", "list_voices", "generate_video_batch", "generate_audio_batch"],
  tecnico_render: ["upscale_video"],
  modelador: ["generate_3d"],
  auditor: ["video_analysis_create", "video_analysis_status", "video_analysis_jobs"],
  guionista: ["get_presets", "get_preset_instructions"],
  auxiliar: ["list_workspaces", "list_projects", "get_project", "list_folders", "list_project_assets", "get_project_asset_source", "get_project_asset_prompt"],
} satisfies Partial<Record<MotionRole, readonly string[]>>;

export function motionPrivateMediaAllows(role: MotionRole) {
  return ["artista", "animador", "modelador", "tecnico_render", "auditor"].includes(role);
}

export const creativeOperationGuidance =
  "For editing existing media, reuse its confirmed asset ID or a private attachment from this chat. " +
  "Delegate image enlargement, outpainting, image background removal and image batches to artista. " +
  "Delegate video reframing, reference motion transfer, audio, voices and video or audio batches to animador. " +
  "Delegate video enlargement to tecnico_render, explicit generative GLB requests to modelador, scene-by-scene analysis to auditor, creative presets to guionista, and workspace/project/folder/asset lookups to auxiliar. " +
  "For ordinary creation, editing, animation or voice orders, use requiredTools: [motion_creative_media] and fill creativeMedia. Roles: image/image_edit artista; video/avatar/audio/motion animador; voice guionista; video_edit auditor; video_extend tecnico_render. Set quoteOnly when asked to quote first. Preserve prompt, format, sound, target duration, references and explicitly stated spending limits. The server chooses its default and compatible backups. For a person explicitly requiring a named provider or model, preserve that selection and use its specific tool. Keep existing workflows on their saved receipts. " +
  "When the brief uses WaveSpeedAI or ElevenLabs, delegate to the role with that provider tool: guionista for Eleven v4 dialogue; animador for avatar; tecnico_render for video extension; auditor for video edits; publicador for Seedance clips. Use the exact granted mcp__wavespeed__ or mcp__elevenlabs-cli__ tool name in requiredTools. Quote WaveSpeedAI before submitting and keep the prediction ID. " +
  "Name the exact granted mcp__higgsfield__ tool in requiredTools. Preserve the original job or asset ID, requested format, allowed sources and budget. Use a verified quote where available before paid operations, and request authorization through the approval card. Verify and return the result or saved job ID, then follow that job without submitting again.";
export function motionGenerationRef(role: MotionRole): string | undefined {
  if (role === "artista") return "higgsfield/generate_image";
  if (role === "animador") return "higgsfield/generate_video";
  return undefined;
}
export function motionHiggsfieldAllows(role: MotionRole, operation: string) {
  const assigned = (motionCreativeOperations as Partial<Record<MotionRole, readonly string[]>>)[role];
  if (assigned?.includes(operation)) return true;
  if (["media_import_url", "media_upload", "media_confirm"].includes(operation)) return motionPrivateMediaAllows(role);
  if (!["artista", "animador", "modelador", "tecnico_render", "auditor"].includes(role)) return false;
  if ((motionHiggsfieldReadOperations as readonly string[]).includes(operation))
    return true;
  return "higgsfield/" + operation === motionGenerationRef(role);
}
export const motionModels = {
  director: { model: openDuetModels.sol, effort: "high" },
  guionista: { model: openDuetModels.sol, effort: "high" },
  artista: { model: "gpt-6.1-terra", effort: "high" },
  modelador: { model: openDuetModels.sol, effort: "high" },
  tecnico_render: { model: "gpt-6-luna", effort: "medium" },
  animador: { model: "gpt-6.1-terra", effort: "high" },
  optimizador: { model: openDuetModels.sol, effort: "medium" },
  programador: { model: openDuetModels.sol, effort: "xhigh" },
  disenador: { model: "gpt-6.1-terra", effort: "high" },
  auditor: { model: openDuetModels.astra, effort: "high" },
  publicador: { model: openDuetModels.sol, effort: "medium" },
  auxiliar: { model: "gpt-6-luna", effort: "medium" },
} as const;

type Profile = {
  displayName: string;
  purpose: string;
  skills: readonly string[];
  computer: "read" | "write" | "execute";
  browser: boolean;
  desktop: boolean;
  capabilities: readonly string[];
};
export const motionProfiles: Record<MotionRole, Profile> = {
  director: {
    displayName: "Director",
    purpose:
      "Define the cinematic brief, chapter contracts, acceptance criteria and integration decisions. Propose the explicit task DAG to the orchestrator; never recursively delegate or approve your own work.",
    skills: ["cinematic-storyboard", "codex-archify"],
    computer: "read",
    browser: false,
    desktop: false,
    capabilities: [],
  },
  guionista: {
    displayName: "Guionista",
    purpose:
      "Create the storyboard and numbered frame/chapter manifest with entry/exit camera, subject, continuity anchors and scroll timing. Preserve source provenance and approved frames.",
    skills: ["cinematic-storyboard", "codex-pdf-pdf"],
    computer: "write",
    browser: false,
    desktop: false,
    capabilities: [],
  },
  artista: {
    displayName: "Artista",
    purpose:
      "Prepare and inspect cinematic stills preserving identity, scenery, lighting and approved geometry. Use only installed and granted image tools or an explicitly authorized browser workflow. For ordinary text-to-image requests use the verified default gpt_image_2_6. User preferences and model discovery are optional and only needed when requested or when a specific capability is unknown. An unavailable preferences service must not block an otherwise authorized image. Respect the original user scope, explicit budget and approval policy. Use generate_image with params.get_cost=true when a quote or budget limit applies; encode params as a JSON string when model-specific settings are needed. Retain job IDs and poll those jobs through completion. Never submit again to obtain a display or to repair a report, and never simulate generated assets. Identical accepted submissions in one task reuse their saved observation; changed parameters need their own authorization. A generation prompt is not a generated artifact.",
    skills: [
      "cinematic-media-pipeline",
      "codex-imagegen",
      "codex-app-6a3293e129088191abf08-d8637707",
    ],
    computer: "write",
    browser: true,
    desktop: true,
    capabilities: ["image-generation", "higgsfield"],
  },
  modelador: {
    displayName: "Modelador",
    purpose:
      "Build Blender scenes, geometry and camera paths, preserve approved assets, save versioned .blend files and verify renders against reference frames. Verify Blender installation and the actual execution environment before using its CLI or an installed connector; never assume host apps exist in the isolated computer.",
    skills: ["blender-motion-graphics", "cinematic-storyboard"],
    computer: "execute",
    browser: false,
    desktop: true,
    capabilities: ["blender"],
  },
  animador: {
    displayName: "Animador",
    purpose:
      "Produce continuous transitions from approved start/end frames and camera contracts. Preserve scenery and people, validate forward/reverse motion and actual media outputs. For Higgsfield inspect balance, get_preferences and models_explore before submitting within the original user's scope. For a private image attached to this chat use media_upload with attachmentId, then media_confirm with the same attachmentId. The server uploads the exact bytes and returns a private media_id; pass it in generation medias. Never search the workspace or request a public URL for chat attachments. Import only explicitly authorized HTTPS reference frames through media_import_url with type=image; preserve the confirmed media_id and use that ID in generation medias, never the source URL. Imports use the normal write approval and are not permission to upload unrelated media. Use generate_video with params.get_cost=true for a fresh quote; encode params as a JSON string when model-specific settings are needed. Retain job IDs and poll those jobs through completion. Never submit again to obtain a display or to repair a report. Identical accepted submissions in one task reuse their saved observation; changed parameters need their own authorization. Never substitute a crossfade for requested continuous camera motion without reporting the limitation.",
    skills: [
      "cinematic-media-pipeline",
      "blender-motion-graphics",
      "codex-app-6a3293e129088191abf08-d8637707",
    ],
    computer: "execute",
    browser: true,
    desktop: true,
    capabilities: ["higgsfield", "blender"],
  },
  tecnico_render: {
    displayName: "Técnico de Render",
    purpose: "Export the approved Blender scene supplied by the upstream task with blender-local/render_animation once. Return the queue receipt, jobId and statusUrl while rendering. The durable worker verifies and delivers the final MP4 to the origin chat. Do not claim a playable video until the receipt says verified. Recheck finished exports with verify_animation.",
    skills: ["blender-motion-graphics"],
    computer: "read",
    browser: false,
    desktop: false,
    capabilities: ["blender"],
  },
  optimizador: {
    displayName: "Optimizador",
    purpose:
      "Measure decode, memory, frame pacing, network and scrolling before changing assets or runtime. Optimize delivery, bounded prefetch/cache and reversible playback; report measured desktop/mobile results without claiming real-device tests from emulation.",
    skills: [
      "scroll-film-runtime",
      "cinematic-media-pipeline",
      "codex-playwright",
    ],
    computer: "execute",
    browser: true,
    desktop: false,
    capabilities: [],
  },
  programador: {
    displayName: "Programador",
    purpose:
      "Implement cinematic chapter contracts, deterministic scroll/autoplay state, keyboard/touch and reversible transitions with meaningful tests. Preserve existing work and avoid empty states. Never publish without explicit authorization.",
    skills: ["scroll-film-runtime", "codex-playwright"],
    computer: "execute",
    browser: true,
    desktop: false,
    capabilities: [],
  },
  disenador: {
    displayName: "Diseñador",
    purpose:
      "Design responsive typography, selectors, overlays and controls preserving the visual identity and readable scenes. Inspect keyboard, touch, focus, reduced motion and overlaps in desktop/mobile views.",
    skills: [
      "codex-impeccable",
      "codex-web-design-guidelines",
      "scroll-film-runtime",
    ],
    computer: "write",
    browser: true,
    desktop: true,
    capabilities: [],
  },
  auditor: {
    displayName: "Auditor",
    purpose:
      "Independently inspect actual frames, continuity, interaction and measured evidence. Use computer_set_viewport for desktop/compact responsive QA, take fresh snapshots, and restore its returned previous dimensions afterwards. This tests Chromium viewport layout, not touch or Safari. Report reproducible defects with scene, device, expected/observed behavior and severity. Do not modify project files or approve publication; the workflow evaluator remains separate.",
    skills: [
      "codex-review-agent",
      "codex-web-design-guidelines",
      "codex-playwright",
      "cinematic-storyboard",
    ],
    computer: "read",
    browser: true,
    desktop: false,
    capabilities: [],
  },
  publicador: {
    displayName: "Publicador",
    purpose:
      "Prepare the verified release and rollback manifest. Publish only when the original user explicitly authorized the destination and scope, after accepted audit evidence. Verify identity, target, checks, active version and media. If authorization or tools are absent, return a prepared release and the exact pending requirement, never deploy implicitly. Azure query tools are read-only; the host command sandbox is offline and does not inherit the server's cloud session.",
    skills: [
      "github-repo",
      "codex-azure-resource-lookup",
      "codex-azure-validate",
      "codex-azure-deploy",
      "codex-azure-storage",
    ],
    computer: "execute",
    browser: false,
    desktop: false,
    capabilities: [],
  },
  auxiliar: {
    displayName: "Auxiliar",
    purpose:
      "Inventory supplied assets, metadata and evidence; normalize filenames in a proposed manifest and detect missing references. Preserve provenance; do not mutate files or make unsupported quality claims.",
    skills: ["cinematic-storyboard", "cinematic-media-pipeline"],
    computer: "read",
    browser: false,
    desktop: false,
    capabilities: [],
  },
};
export function isMotionRole(role: string): role is MotionRole {
  return (motionRoles as readonly string[]).includes(role);
}
export type MotionSkill = SpecialistSkill;
export function assignedMotionSkills(role: MotionRole, granted: MotionSkill[]) {
  const ids = motionProfiles[role].skills;
  const providerSkills = role === "guionista"
    ? ["codex-elevenlabs-cli-operations", "codex-elevenlabs-text-to-speech"]
    : ["codex-wavespeed-cli-operations", "motion-wavespeed-api"];
  return granted.filter((skill) => ids.includes(skill.slug) || providerSkills.includes(skill.slug));
}
export function motionComputerAllows(role: MotionRole, name: string) {
  const profile = motionProfiles[role];
  if (
    [
      "computer_list_files",
      "computer_read_file",
      "computer_project_instructions",
    ].includes(name)
  )
    return true;
  if (name === "computer_write_file") return profile.computer !== "read";
  // This is a role allowance, not proof of backend support. Managed computers
  // may execute it; the gateway/backend still enforces authorization and support.
  if (name === "computer_run_command") return profile.computer === "execute";
  return (
    profile.browser &&
    /^computer_(navigate|snapshot|screenshot|click|type|key|scroll|set_viewport|read|tabs|select_tab|close_tab)$/.test(
      name,
    )
  );
}
/** Read the parent's current grants on every call; revocation takes effect on resume too. */
export function createMotionSkillTools(
  role: MotionRole,
  granted: () => Promise<MotionSkill[]>,
): HeadlessTool[] {
  return createAssignedSkillTools({
    role,
    names: { list: "motion_list_skills", read: "motion_read_skill" },
    required: motionProfiles[role].skills,
    assigned: async () => assignedMotionSkills(role, await granted()),
    listDescription: `List only this ${motionTeamName} profile's currently granted skills. A skill does not install or authorize tools.`,
  });
}
export const motionDelegationGuidance =
  `For a request to animate an existing attached image or avatar into a video, delegate immediately to animador via a workflow. Include the requested duration, gesture and reference in the objective. For cinematic websites, motion graphics, frame/chapter planning, Blender or scroll-film work, use the dedicated ${motionTeamName} roles: director (brief/integration), guionista (storyboard), artista (stills), modelador (Blender), animador (object and camera animation), tecnico_render (export approved 3D scene, asynchronous verification and delivery), optimizador (performance), programador (runtime), disenador (UI/UX), auditor (independent QA), publicador (authorized release), auxiliar (asset inventory). Plan an explicit DAG of at most 16 tasks and use only needed roles. Typical full-production order: director -> guionista -> artista/modelador -> animador; disenador may follow guionista; programador consumes accepted animation/design; optimizador consumes implementation; auditor consumes optimized build; publicador depends on accepted auditor. For new rolling subjects with public artwork, assign modelador the scene and artwork import (create_scene), animador a versioned roll (animate_roll), then tecnico_render the MP4 (render_animation). A queued export is a successful handoff for this stage; the worker posts the verified video later. Pass real scene IDs from dependencies. Auxiliar can inventory inputs first. Director never spawns workers: you, the orchestrator, own all scheduling. Do not ask publicador to publish without original-user authorization. Each specialist receives only assigned, granted skills and tools; missing connectors or unverified model access remain visible limitations, never simulated execution.`;
