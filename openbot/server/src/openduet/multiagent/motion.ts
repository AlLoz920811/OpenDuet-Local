import type { HeadlessTool } from "@openbot/toolkit/headless-tools";
import { z } from "zod";
import { openDuetModels } from "../model-selection";

export const motionRoles = [
  "director",
  "guionista",
  "artista",
  "modelador",
  "animador",
  "optimizador",
  "programador",
  "disenador",
  "auditor",
  "publicador",
  "auxiliar",
] as const;
export type MotionRole = (typeof motionRoles)[number];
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
export function motionGenerationRef(role: MotionRole): string | undefined {
  if (role === "artista") return "higgsfield/generate_image";
  if (role === "animador") return "higgsfield/generate_video";
  return undefined;
}
export function motionHiggsfieldAllows(role: MotionRole, operation: string) {
  if (role !== "artista" && role !== "animador") return false;
  if ((motionHiggsfieldReadOperations as readonly string[]).includes(operation))
    return true;
  // Importing authorized reference frames mutates provider storage and keeps its
  // ordinary write approval; it is not a status/read operation.
  if (operation === "media_import_url") return role === "animador";
  // Native MCP cost preflights use get_cost on the same generation operation;
  // they keep the connector's ordinary write approval classification.
  return (
    operation === (role === "artista" ? "generate_image" : "generate_video")
  );
}
export const motionModels = {
  director: { model: openDuetModels.sol, effort: "high" },
  guionista: { model: openDuetModels.sol, effort: "high" },
  artista: { model: "gpt-6.1-terra", effort: "high" },
  modelador: { model: openDuetModels.sol, effort: "high" },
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
      "Prepare and inspect cinematic stills preserving identity, scenery, lighting and approved geometry. Use only installed and granted image tools or an explicitly authorized browser workflow. For Higgsfield inspect balance, get_preferences and models_explore before submitting within the original user's scope. Use generate_image with params.get_cost=true for a fresh quote; encode params as a JSON string when model-specific settings are needed. Retain job IDs and poll those jobs through completion. Never submit again to obtain a display or to repair a report, and never simulate generated assets. Identical accepted submissions in one task reuse their saved observation; changed parameters need their own authorization. A generation prompt is not a generated artifact.",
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
      "Produce continuous transitions from approved start/end frames and camera contracts. Preserve scenery and people, validate forward/reverse motion and actual media outputs. For Higgsfield inspect balance, get_preferences and models_explore before submitting within the original user's scope. Import only explicitly authorized HTTPS reference frames through media_import_url with type=image; preserve the confirmed media_id and use that ID in generation medias, never the source URL. Imports use the normal write approval and are not permission to upload unrelated media. Use generate_video with params.get_cost=true for a fresh quote; encode params as a JSON string when model-specific settings are needed. Retain job IDs and poll those jobs through completion. Never submit again to obtain a display or to repair a report. Identical accepted submissions in one task reuse their saved observation; changed parameters need their own authorization. Never substitute a crossfade for requested continuous camera motion without reporting the limitation.",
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
export type MotionSkill = {
  slug: string;
  title: string;
  summary: string;
  instructions: string;
};
export function assignedMotionSkills(role: MotionRole, granted: MotionSkill[]) {
  const ids = motionProfiles[role].skills;
  return granted.filter((skill) => ids.includes(skill.slug));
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
  return [
    {
      definition: {
        name: "motion_list_skills",
        description:
          "List only this Motion profile's currently granted skills. A skill does not install or authorize tools.",
        parameters: z.toJSONSchema(z.strictObject({})),
      },
      execute: async () => {
        const skills = assignedMotionSkills(role, await granted());
        return JSON.stringify({
          role,
          skills: skills.map(({ slug, title, summary }) => ({
            slug,
            title,
            summary,
          })),
          missing: motionProfiles[role].skills.filter(
            (slug) => !skills.some((skill) => skill.slug === slug),
          ),
        });
      },
    },
    {
      definition: {
        name: "motion_read_skill",
        description:
          "Read an assigned and currently granted skill before applying it. User scope and existing permissions always take precedence.",
        parameters: z.toJSONSchema(z.strictObject({ slug: z.string().min(1) })),
      },
      execute: async (args) => {
        const { slug } = z
          .strictObject({ slug: z.string().min(1) })
          .parse(args);
        const skill = assignedMotionSkills(role, await granted()).find(
          (skill) => skill.slug === slug,
        );
        if (!skill)
          throw new Error("Skill is not assigned and granted to this profile.");
        return JSON.stringify(skill);
      },
    },
  ];
}
export const motionDelegationGuidance =
  "For cinematic websites, motion graphics, frame/chapter planning, Blender or scroll-film work, use the dedicated Motion roles: director (brief/integration), guionista (storyboard), artista (stills), modelador (Blender), animador (transitions), optimizador (performance), programador (runtime), disenador (UI/UX), auditor (independent QA), publicador (authorized release), auxiliar (asset inventory). Plan an explicit DAG of at most 16 tasks and use only needed roles. Typical full-production order: director -> guionista -> artista/modelador -> animador; disenador may follow guionista; programador consumes accepted animation/design; optimizador consumes implementation; auditor consumes optimized build; publicador depends on accepted auditor. Auxiliar can inventory inputs first. Director never spawns workers: you, the orchestrator, own all scheduling. Do not ask publicador to publish without original-user authorization. Each specialist receives only assigned, granted skills and tools; missing connectors or unverified model access remain visible limitations, never simulated execution.";
