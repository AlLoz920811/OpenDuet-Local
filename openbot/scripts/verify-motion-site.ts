import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assessChatCompletion, sanitize } from "./verify-motion-delegation";
import {
  makeMediaApi,
  mediaReplyMessage,
  mediaRunError,
  parseMediaOptions,
  type selectMediaWorkflow,
} from "./verify-motion-media";

const OUTPUT_ROOT = fileURLToPath(
  new URL("../output/motion-site-verification/", import.meta.url),
);
const MARKER = "motion-site-result:";
const VIDEO_MODELS = ["seedance_2_5", "kling3_0", "minimax_h3"] as const;
const ROLES = [
  "director",
  "animador",
  "programador",
  "optimizador",
  "auditor",
  "publicador",
] as const;
const PRODUCTION_ROLES = [
  "animador",
  "programador",
  "optimizador",
  "auditor",
  "publicador",
] as const;
const UUID = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
type Json = Record<string, unknown>;
type Workflow = Parameters<typeof selectMediaWorkflow>[0][number];
type Message = Exclude<Parameters<typeof assessChatCompletion>[2], undefined>;
type ChatEvents = Parameters<typeof assessChatCompletion>[0];
export type SiteConfig = {
  workspace: string;
  briefPath: string;
  previewUrl: string;
} & (
  | {
      phase?: "diagnostic";
      maxVideoCredits: number;
      videoModelId: (typeof VIDEO_MODELS)[number];
      handoffPath?: never;
      upstreamWorkflowId?: never;
      rejectedJobId?: never;
    }
  | {
      phase: "production";
      maxVideoCredits: 0;
      videoModelId?: never;
      handoffPath: string;
      upstreamWorkflowId: string;
      rejectedJobId: string;
    }
);
type SiteRun = {
  channel: { id: string; threadId: string };
  runId: string;
  apiUrl: string;
  output: string;
  config: SiteConfig;
};

export function selectSiteWorkflow(
  workflows: Workflow[],
  run: Pick<SiteRun, "channel" | "runId"> & { config?: SiteConfig },
) {
  const candidates = workflows.filter(
    (item) => item.threadId === run.channel.threadId,
  );
  const exact = candidates.filter((item) => item.sourceRunId === run.runId);
  if (run.config?.phase === "production") {
    if (exact.length > 1)
      throw new Error(
        "Multiple workflows match this production run; do not choose or resubmit.",
      );
    return exact[0];
  }
  if (candidates.length > 1)
    throw new Error(
      "Multiple workflows found; do not choose or resubmit automatically.",
    );
  if (exact.length === 1) return exact[0];
  if (candidates.length === 1 && !candidates[0]?.sourceRunId)
    return candidates[0];
  return undefined;
}

function object(value: unknown): Json {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Expected a JSON object.");
  return value as Json;
}
function withinProject(path: unknown, workspace: string): path is string {
  return (
    typeof path === "string" &&
    path.startsWith(`${workspace}/`) &&
    path.split("/").every((part) => !!part && part !== "." && part !== "..") &&
    !/[\\?#]/.test(path) &&
    ![...path].some((character) => character.charCodeAt(0) < 32)
  );
}

/** Paths address the existing Docker workspace; this harness never uploads a site. */
export function validateSiteConfig(value: unknown): SiteConfig {
  const config = object(value);
  if (
    Object.keys(config).some(
      (key) =>
        ![
          "workspace",
          "briefPath",
          "previewUrl",
          "maxVideoCredits",
          "videoModelId",
          "phase",
          "handoffPath",
          "upstreamWorkflowId",
          "rejectedJobId",
        ].includes(key),
    )
  )
    throw new Error("Unknown site configuration field.");
  if (
    config.phase !== undefined &&
    config.phase !== "diagnostic" &&
    config.phase !== "production"
  )
    throw new Error("Unknown site phase.");
  if (
    config.phase !== "production" &&
    !VIDEO_MODELS.some((model) => model === config.videoModelId)
  )
    throw new Error(
      "videoModelId must explicitly select a reviewed video model.",
    );
  if (
    typeof config.workspace !== "string" ||
    !/^PROJECTS\/[a-z0-9][a-z0-9_-]{0,63}$/.test(config.workspace)
  )
    throw new Error(
      "workspace must be one specific PROJECTS/<slug> directory.",
    );
  if (
    !withinProject(config.briefPath, config.workspace) ||
    !config.briefPath.endsWith(".json")
  )
    throw new Error("briefPath must be a JSON file inside the project.");
  if (
    typeof config.maxVideoCredits !== "number" ||
    !Number.isFinite(config.maxVideoCredits) ||
    config.maxVideoCredits < 0 ||
    config.maxVideoCredits > 40
  )
    throw new Error(
      "maxVideoCredits must be an explicit cap between 0 and 40.",
    );
  const url = new URL(String(config.previewUrl));
  if (
    !["http:", "https:"].includes(url.protocol) ||
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error(
      "previewUrl must be a local URL without credentials, query or hash.",
    );
  const common = {
    workspace: config.workspace,
    briefPath: config.briefPath,
    previewUrl: url.href,
  };
  if (config.phase === "production") {
    if (
      config.maxVideoCredits !== 0 ||
      config.videoModelId !== undefined ||
      !UUID.test(String(config.upstreamWorkflowId)) ||
      !UUID.test(String(config.rejectedJobId)) ||
      !withinProject(config.handoffPath, config.workspace) ||
      !config.handoffPath.endsWith(".md")
    )
      throw new Error(
        "Production needs zero generation credits, an in-project handoff and exact upstream workflow/rejected-job IDs; no video model.",
      );
    return {
      ...common,
      phase: "production",
      maxVideoCredits: 0,
      handoffPath: config.handoffPath,
      upstreamWorkflowId: String(config.upstreamWorkflowId),
      rejectedJobId: String(config.rejectedJobId),
    };
  }
  if (
    [config.handoffPath, config.upstreamWorkflowId, config.rejectedJobId].some(
      (entry) => entry !== undefined,
    )
  )
    throw new Error(
      "Production provenance requires the explicit production phase.",
    );
  return {
    ...common,
    ...(config.phase === "diagnostic" ? { phase: "diagnostic" as const } : {}),
    maxVideoCredits: config.maxVideoCredits as number,
    videoModelId: config.videoModelId as (typeof VIDEO_MODELS)[number],
  };
}

/** A scoped, auditable model amendment never rewrites the submitted plan/run. */
export function applySiteModelAmendment(
  config: SiteConfig,
  run: Pick<SiteRun, "runId" | "channel">,
  value: unknown,
): { config: SiteConfig; amendment: Json } {
  if (config.phase === "production")
    throw new Error("Production forbids generation and model amendments.");
  const amendment = object(value);
  if (
    Object.keys(amendment).some(
      (key) =>
        ![
          "version",
          "initialRunId",
          "threadId",
          "briefPath",
          "previousModelId",
          "videoModelId",
          "maxVideoCredits",
          "reason",
          "authorizedAt",
        ].includes(key),
    ) ||
    amendment.version !== 1 ||
    amendment.initialRunId !== run.runId ||
    amendment.threadId !== run.channel.threadId ||
    amendment.briefPath !== config.briefPath ||
    amendment.previousModelId !== config.videoModelId ||
    amendment.maxVideoCredits !== config.maxVideoCredits ||
    amendment.videoModelId === config.videoModelId ||
    typeof amendment.reason !== "string" ||
    !amendment.reason.trim() ||
    amendment.reason.length > 2000 ||
    typeof amendment.authorizedAt !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(
      amendment.authorizedAt,
    ) ||
    !Number.isFinite(Date.parse(amendment.authorizedAt))
  )
    throw new Error(
      "Model amendment must match this run, brief and unchanged credit cap.",
    );
  return {
    config: validateSiteConfig({
      ...config,
      videoModelId: amendment.videoModelId,
    }),
    amendment: structuredClone(amendment),
  };
}

/** Keep coordinator tool arguments small; detailed inputs live in the reviewed brief. */
export function buildSitePlan(config: SiteConfig) {
  if (config.phase === "production") {
    const objectives = [
      `Read ${config.handoffPath} and brief. Prepare 8 frames, 6 existing links and FFmpeg 19→20 editorial master/reverse from originals only. Save manifest/hashes/script/QA. Rejected job is history: no Higgsfield calls or generation.`,
      "Read handoff+manifest; build original HTML/CSS/JS locally. All 8 scenes via reversible scroll/autoplay. Serve preview with HTTP 206 Range and video MIME; retain last frame while loading.",
      "Measure/fix loading and scroll both ways; test desktop/compact/autoplay through20 and actual HTTP206/video MIME. Preserve8scenes; save optimization.json including Range probe evidence.",
      "Independently inspect desktop/compact browser interaction, forward/reverse/autoplay/buffering/resize/controls. Read Optimizer Range evidence; do not claim your own header probe. Report checks/screenshots in outcome.evidence; do not write or edit project files.",
      "Only after accepted audit, verify preview/assets/HTTP Range 206; persist the accepted Auditor dependency as audit.json, write delivery.json and return local URL. No cloud deployment, app edits or generation.",
    ];
    const criteria = [
      "Record {stage,manifestPath,frames:[{path,sha256}],newGenerations:0,upstreamWorkflowId,rejectedJobId,editorial:{forwardPath,forwardSha256,reversePath,reverseSha256,scriptPath,reportPath,method:'whip_pan_with_concealed_cut'}}. Real local files; 8 distinct frames.",
      "Record {stage,indexPath}; artifacts include real index,CSS,JS.",
      "Record {stage,reportPath,desktopPassed:true,mobilePassed:true}; actual measured checks.",
      "Record {stage,verdict:'pass',desktopPassed:true,mobilePassed:true,autoplayPassed:true,reversePassed:true,screenshots:[{ref,viewport:'desktop'},{ref,viewport:'compact'}]}; actual observations, otherwise fail. No file writes.",
      `Record {stage,indexPath,auditPath,previewUrl:${JSON.stringify(config.previewUrl)},status:'ready',httpRangePassed:true}; artifacts audit.json and delivery.json.`,
    ];
    const plan = {
      objective: `NEW local production phase in ${config.workspace}; handoff:${config.handoffPath}. Upstream ${config.upstreamWorkflowId} remains failed history, not resumed/cancelled/recreated. Zero new generation/spend; preserve approvals. Each outcome.evidence:${MARKER}JSON stage=role.`,
      tasks: PRODUCTION_ROLES.map((role, i) => ({
        id: role,
        role,
        objective: objectives[i],
        acceptance: [criteria[i]],
        dependsOn: i ? [PRODUCTION_ROLES[i - 1]] : [],
      })),
    };
    if (JSON.stringify(plan).length > 3600)
      throw new Error(
        "Production plan exceeds compact coordinator argument budget.",
      );
    return plan;
  }
  const objectives = [
    `Read ${config.briefPath}; plan 8 real chapters in outcome. No files or media generation.`,
    `Read brief; prepare 8 supplied frames+6 transitions and manifest/hashes. Last19→20: verify ${config.videoModelId} supports exact start/end; use reviewed brief parameters, import via media_import_url; quote first, submit ONE silent6s1080p video under cap. Keep jobID; poll, never regenerate.`,
    "Read brief and manifest; build original HTML/CSS/JS site in project. Scroll forward/back and autoplay cover all 8 frames; local preview only.",
    "Measure and fix loading/scroll gaps; verify desktop/mobile and autoplay completion. Save optimization.json; preserve all 8 scenes.",
    "Read reports/code; independently inspect preview and scroll both ways. Report actual desktop/mobile checks and blockers; do not modify files.",
    "After accepted audit, verify the existing local preview and all assets, record delivery.json and return its URL. No cloud, production or new media.",
  ];
  const criteria = [
    "8 chapters grounded in supplied frames; record {stage,chapters:8}.",
    "Record {stage,manifestPath,frames:[{path,sha256}],video:{jobId,modelId,status,quotedCredits,outputUrl}}; 8 distinct files/hashes, video completed within cap.",
    "Record {stage,indexPath}; artifacts include real index, CSS and JS paths.",
    "Record {stage,reportPath,desktopPassed:true,mobilePassed:true}; measured evidence, no fabricated results.",
    "Record {stage,verdict:'pass',desktopPassed:true,mobilePassed:true}; otherwise report failures honestly.",
    `Record {stage,indexPath,previewUrl:${JSON.stringify(config.previewUrl)},status:'ready'}; artifacts include delivery.json.`,
  ];
  const plan = {
    objective: `Build 8-frame local site in ${config.workspace}; brief:${config.briefPath}. Max ONE paid video <=${config.maxVideoCredits}cr; no other generation/production. Preserve approvals. Each outcome.evidence:${MARKER}JSON with stage=role and required fields.`,
    tasks: ROLES.map((role, i) => ({
      id: role,
      role,
      objective: objectives[i],
      acceptance: [criteria[i]],
      dependsOn: i ? [ROLES[i - 1]] : [],
    })),
  };
  if (JSON.stringify(plan).length > 3600)
    throw new Error("Site plan exceeds compact coordinator argument budget.");
  return plan;
}

export function buildSitePrompt(config: SiteConfig) {
  if (config.phase === "production")
    return `Actualizo la instrucción anterior que impedía crear otro workflow: autoriza UNA fase nueva de producción local; conserva el anterior fallido y no lo reanudes. No lo canceles ni recrees ni repitas sus efectos. El Director aceptado y el job rechazado son antecedentes del handoff. Call run_multi_agent_workflow ONCE with this exact JSON; no expansion, no start_task, no new generation/spending, no cloud publishing. Preserve normal approvals and this new phase's IDs after interruption. Return the local link only after accepted real audit.\n${JSON.stringify(buildSitePlan(config))}`;
  return `Call run_multi_agent_workflow ONCE with this exact JSON, without expanding instructions. Follow the existing approval gateway. Never create a replacement workflow after interruption; preserve IDs and report blocks. No start_task, extra generation, cloud deployment or copied complete site. Return actual local preview only after accepted audit.\n${JSON.stringify(buildSitePlan(config))}`;
}

/** The prior failed run supplies an accepted Director only, never a completed site. */
export function assessProductionUpstream(
  workflow: Workflow | undefined,
  config: SiteConfig,
) {
  if (config.phase !== "production")
    return { ok: true, errors: [] as string[] };
  const errors: string[] = [];
  const director =
    workflow?.tasks.filter(
      (task) => task.id === "director" && task.role === "director",
    ) ?? [];
  if (
    workflow?.id !== config.upstreamWorkflowId ||
    workflow.status !== "failed"
  )
    errors.push(
      "The diagnostic upstream must remain the exact failed historical workflow.",
    );
  if (
    director.length !== 1 ||
    director[0]?.status !== "completed" ||
    director[0]?.verdict?.accepted !== true ||
    !director[0]?.outcome ||
    !workflow?.events.some(
      (event) =>
        event.type === "agent.started" &&
        event.taskId === "director" &&
        event.model,
    )
  )
    errors.push("The upstream Director's accepted execution is not proven.");
  return { ok: !errors.length, errors };
}

/** Verifies accepted outcomes, not independent filesystem, visual or performance facts. */
export function assessSiteWorkflow(
  workflow: Workflow | undefined,
  config: SiteConfig,
) {
  const errors: string[] = [];
  const records: Json[] = [];
  let legacyDirectorFirstLineUsed = false;
  if (workflow?.status !== "completed")
    errors.push(`Workflow is ${workflow?.status ?? "absent"}.`);
  const tasks = workflow?.tasks ?? [];
  const roles = config.phase === "production" ? PRODUCTION_ROLES : ROLES;
  if (
    config.phase === "production" &&
    workflow?.id === config.upstreamWorkflowId
  )
    errors.push(
      "Production must be a separate workflow, not the diagnostic upstream.",
    );
  if (tasks.length !== roles.length)
    errors.push(`Expected exactly ${roles.length} site tasks.`);
  for (const [i, role] of roles.entries()) {
    const matching = tasks.filter(
      (task) => task.id === role && task.role === role,
    );
    const task = matching[0];
    if (matching.length !== 1 || !task) {
      errors.push(`${role}: missing or duplicate task.`);
      continue;
    }
    if (
      JSON.stringify(task.dependsOn) !== JSON.stringify(i ? [roles[i - 1]] : [])
    )
      errors.push(`${role}: invalid dependency.`);
    if (
      task.status !== "completed" ||
      !task.verdict?.accepted ||
      task.pendingAction?.length ||
      task.uncertainActions?.length ||
      !workflow?.events.some(
        (event) =>
          event.type === "agent.started" &&
          event.taskId === role &&
          event.model,
      )
    )
      errors.push(`${role}: accepted terminal execution and model not proven.`);
    const evidence = (task.outcome?.evidence ?? []).filter((entry) =>
      entry.startsWith(MARKER),
    );
    // The first real Director ran before workflowObjective reached specialists.
    // Preserve its accepted, exact first-line record without rewriting evidence.
    let firstLine: Json | undefined;
    if (role === "director") {
      try {
        firstLine = object(
          JSON.parse((task.outcome?.text ?? "").split(/\r?\n/, 1)[0] ?? ""),
        );
      } catch {
        // Ordinary prose is not a legacy result record.
      }
    }
    const legacy =
      firstLine?.stage === "director" &&
      firstLine.chapters === 8 &&
      Object.keys(firstLine).length === 2;
    const conflictingTextRecord =
      firstLine && ("stage" in firstLine || "chapters" in firstLine);
    if (
      (evidence.length !== 1 && !(evidence.length === 0 && legacy)) ||
      (evidence.length > 0 && conflictingTextRecord)
    ) {
      errors.push(`${role}: expected one result record.`);
      continue;
    }
    let record: Json;
    try {
      if (evidence.length === 0 && legacy && firstLine) {
        record = firstLine;
        legacyDirectorFirstLineUsed = true;
      } else
        record = object(JSON.parse((evidence[0] ?? "").slice(MARKER.length)));
    } catch {
      errors.push(`${role}: invalid result JSON.`);
      continue;
    }
    records.push(record);
    if (record.stage !== role) errors.push(`${role}: mismatched stage.`);
    if (role === "director" && record.chapters !== 8)
      errors.push("Director must plan eight chapters.");
    if (role === "animador") {
      const frames = Array.isArray(record.frames)
        ? record.frames.filter(
            (frame): frame is Json =>
              !!frame && typeof frame === "object" && !Array.isArray(frame),
          )
        : [];
      if (
        !withinProject(record.manifestPath, config.workspace) ||
        frames.length !== 8 ||
        frames.some(
          (frame) =>
            !withinProject(frame.path, config.workspace) ||
            !/\.(png|webp|jpe?g)$/i.test(String(frame.path)) ||
            !/^[a-f\d]{64}$/i.test(String(frame.sha256)),
        ) ||
        new Set(frames.map((frame) => frame.path)).size !== 8 ||
        new Set(frames.map((frame) => String(frame.sha256).toLowerCase()))
          .size !== 8
      )
        errors.push(
          "Animador must provide eight distinct raster paths/hashes and a local manifest.",
        );
      if (config.phase === "production") {
        const editorial =
          record.editorial &&
          typeof record.editorial === "object" &&
          !Array.isArray(record.editorial)
            ? (record.editorial as Json)
            : {};
        if (
          record.newGenerations !== 0 ||
          record.upstreamWorkflowId !== config.upstreamWorkflowId ||
          record.rejectedJobId !== config.rejectedJobId ||
          record.video !== undefined
        )
          errors.push(
            "Production must record exact upstream/rejected job and zero new generations, not a completed generation deliverable.",
          );
        if (
          editorial.method !== "whip_pan_with_concealed_cut" ||
          !withinProject(editorial.forwardPath, config.workspace) ||
          !String(editorial.forwardPath).endsWith(".mp4") ||
          !withinProject(editorial.reversePath, config.workspace) ||
          !String(editorial.reversePath).endsWith(".mp4") ||
          editorial.forwardPath === editorial.reversePath ||
          !/^[a-f\d]{64}$/i.test(String(editorial.forwardSha256)) ||
          !/^[a-f\d]{64}$/i.test(String(editorial.reverseSha256)) ||
          String(editorial.forwardSha256).toLowerCase() ===
            String(editorial.reverseSha256).toLowerCase() ||
          !withinProject(editorial.scriptPath, config.workspace) ||
          !withinProject(editorial.reportPath, config.workspace)
        )
          errors.push(
            "Production requires real editorial forward/reverse MP4 paths/hashes, script and local QA report.",
          );
      } else {
        const video =
          record.video &&
          typeof record.video === "object" &&
          !Array.isArray(record.video)
            ? (record.video as Json)
            : {};
        let validUrl = false;
        try {
          const url = new URL(String(video.outputUrl));
          validUrl =
            url.protocol === "https:" && !url.username && !url.password;
        } catch {}
        if (
          video.modelId !== config.videoModelId ||
          video.status !== "completed" ||
          !/^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(
            String(video.jobId),
          ) ||
          !validUrl ||
          typeof video.quotedCredits !== "number" ||
          !Number.isFinite(video.quotedCredits) ||
          video.quotedCredits < 0 ||
          video.quotedCredits > config.maxVideoCredits
        )
          errors.push(
            `Animador must return one completed, quoted ${config.videoModelId} job within the reviewed cap.`,
          );
      }
    }
    if (
      (role === "programador" || role === "publicador") &&
      (!withinProject(record.indexPath, config.workspace) ||
        !String(record.indexPath).endsWith("/index.html"))
    )
      errors.push(`${role}: missing project index.html.`);
    if (
      (role === "optimizador" || role === "auditor") &&
      (record.desktopPassed !== true || record.mobilePassed !== true)
    )
      errors.push(`${role}: desktop/mobile checks not passed.`);
    if (
      role === "optimizador" &&
      !withinProject(record.reportPath, config.workspace)
    )
      errors.push("Optimizador must provide a local report.");
    if (role === "auditor" && record.verdict !== "pass")
      errors.push("Independent audit did not pass.");
    if (
      config.phase === "production" &&
      role === "auditor" &&
      (record.autoplayPassed !== true ||
        record.reversePassed !== true ||
        !Array.isArray(record.screenshots) ||
        !["desktop", "compact"].every((viewport) =>
          (record.screenshots as unknown[]).some(
            (entry) =>
              !!entry &&
              typeof entry === "object" &&
              !Array.isArray(entry) &&
              (entry as Json).viewport === viewport &&
              typeof (entry as Json).ref === "string" &&
              !!String((entry as Json).ref).trim(),
          ),
        ))
    )
      errors.push(
        "Production audit needs actual autoplay/reverse checks and desktop/compact screenshot references in its outcome.",
      );
    if (
      config.phase === "production" &&
      role === "publicador" &&
      (record.httpRangePassed !== true ||
        !withinProject(record.auditPath, config.workspace) ||
        !String(record.auditPath).endsWith("/audit.json") ||
        !task.outcome?.artifacts.includes(String(record.auditPath)))
    )
      errors.push(
        "Production delivery needs HTTP Range verification and the persisted accepted audit.json artifact.",
      );
    if (
      role === "publicador" &&
      (record.status !== "ready" || record.previewUrl !== config.previewUrl)
    )
      errors.push("Local delivery URL/status does not match configuration.");
    if (
      ["animador", "programador", "optimizador", "publicador"].includes(role) &&
      !task.outcome?.artifacts.length
    )
      errors.push(`${role}: no artifact paths returned.`);
  }
  const programmer = records.find((record) => record.stage === "programador");
  const publisher = records.find((record) => record.stage === "publicador");
  if (programmer && publisher && programmer.indexPath !== publisher.indexPath)
    errors.push("Published index differs from the implemented entry point.");
  return {
    ok: !errors.length,
    errors,
    records,
    legacyDirectorFirstLineUsed,
    evidenceSource: "accepted-task-outcomes",
    artifactsIndependentlyVerified: false,
  };
}

function outputDirectory(path: string) {
  const out = resolve(path),
    rel = relative(OUTPUT_ROOT, out);
  if (
    rel === ".." ||
    rel.startsWith("../") ||
    rel.startsWith("..\\") ||
    isAbsolute(rel)
  )
    throw new Error(
      "Observe only an output/motion-site-verification run folder.",
    );
  return out;
}
async function save(out: string, name: string, value: unknown) {
  await writeFile(resolve(out, name), JSON.stringify(sanitize(value), null, 2));
}

export async function verifySite(args: string[]) {
  const opt = parseMediaOptions(args);
  if (!opt.config && !opt.run && !opt.observe) {
    console.log(
      "Prepare: --config file.json (GET only). Execute once: --run --config file.json. Observe existing IDs: --observe output/motion-site-verification/<run> (GET only). Brief and sources must already exist in Docker. No automatic approval, resume or resubmission.",
    );
    return;
  }
  const api = makeMediaApi(opt);
  let run: SiteRun, out: string;
  let modelAmendment: Json | undefined;
  let legacyVideoModelInferred = false;
  if (opt.observe) {
    out = outputDirectory(opt.observe);
    run = JSON.parse(await readFile(resolve(out, "run.json"), "utf8"));
    const stored = object(run.config);
    // The first submitted run predates explicit model configuration. Only that
    // historical schema had Seedance fixed in its plan; new configs require it.
    legacyVideoModelInferred =
      stored.phase !== "production" && stored.videoModelId === undefined;
    run.config = validateSiteConfig(
      legacyVideoModelInferred
        ? { ...stored, videoModelId: "seedance_2_5" }
        : stored,
    );
    if (
      !run.channel?.id ||
      !run.channel.threadId ||
      !run.runId ||
      run.apiUrl !== opt.url
    )
      throw new Error("Existing run identity/API origin does not match.");
    try {
      const revised = applySiteModelAmendment(
        run.config,
        run,
        JSON.parse(
          await readFile(resolve(out, "model-amendment.json"), "utf8"),
        ),
      );
      run.config = revised.config;
      modelAmendment = revised.amendment;
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !("code" in error) ||
        error.code !== "ENOENT"
      )
        throw error;
    }
  } else {
    if (!opt.config)
      throw new Error("A reviewed site configuration is required.");
    const config = validateSiteConfig(
      JSON.parse(await readFile(resolve(opt.config), "utf8")),
    );
    const prompt = buildSitePrompt(config);
    if (config.phase === "production") {
      const upstream = assessProductionUpstream(
        await api<Workflow>(`/api/multi-agent/${config.upstreamWorkflowId}`),
        config,
      );
      if (!upstream.ok) throw new Error(upstream.errors.join(" "));
    }
    const catalog = await api<{
      profiles: {
        role: string;
        model: string;
        missingSkills: string[];
        tools: { name: string; ref?: string }[];
      }[];
    }>("/api/multi-agent/models");
    const readiness = (
      config.phase === "production" ? PRODUCTION_ROLES : ROLES
    ).map((role) => {
      const profile = catalog.profiles?.find((entry) => entry.role === role);
      const required = [
        "motion_read_skill",
        "computer_read_file",
        ...(role === "director"
          ? []
          : role === "auditor"
            ? [
                "computer_navigate",
                "computer_snapshot",
                ...(config.phase === "production"
                  ? [
                      "computer_set_viewport",
                      "computer_screenshot",
                      "computer_click",
                      "computer_scroll",
                    ]
                  : []),
              ]
            : [
                "computer_project_instructions",
                "computer_write_file",
                "computer_run_command",
              ]),
      ];
      return {
        role,
        model: profile?.model,
        missingSkills: profile?.missingSkills ?? ["profile unavailable"],
        missingTools: [
          ...required.filter(
            (name) => !profile?.tools?.some((tool) => tool.name === name),
          ),
          ...(role === "animador" && config.phase !== "production"
            ? [
                "models_explore",
                "balance",
                "get_preferences",
                "media_import_url",
                "generate_video",
                "job_status",
                "jobs_wait",
              ]
                .filter(
                  (name) =>
                    !profile?.tools?.some(
                      (tool) => tool.ref === `higgsfield/${name}`,
                    ),
                )
                .map((name) => `higgsfield/${name}`)
            : []),
        ],
      };
    });
    if (
      readiness.some(
        (entry) =>
          !entry.model ||
          entry.missingSkills.length ||
          entry.missingTools.length,
      )
    )
      throw new Error(`Profiles are not ready: ${JSON.stringify(readiness)}`);
    if (!opt.run) {
      console.log(
        JSON.stringify(
          {
            phase: "prepared",
            noChatSubmitted: true,
            readiness,
            config,
            plan: buildSitePlan(config),
            dockerInputsIndependentlyChecked: false,
          },
          null,
          2,
        ),
      );
      return;
    }
    out = resolve(
      OUTPUT_ROOT,
      `${new Date().toISOString().replace(/[:.]/g, "-")}-${crypto.randomUUID().slice(0, 8)}`,
    );
    await mkdir(out, { recursive: true });
    await save(out, "profiles.json", catalog.profiles);
    await writeFile(resolve(out, "prompt.txt"), prompt);
    const { channel } = await api<{ channel: SiteRun["channel"] }>(
      "/api/channels",
      { agentIds: ["openduet"] },
    );
    run = {
      channel,
      runId: crypto.randomUUID(),
      apiUrl: opt.url,
      output: out,
      config,
    };
    await save(out, "run.json", run);
    console.log(
      JSON.stringify({
        phase: "submitting-once",
        output: out,
        threadId: channel.threadId,
        runId: run.runId,
      }),
    );
    try {
      await save(
        out,
        "chat.ack.json",
        await api<Json>("/api/copilotkit/agent/openduet/run", {
          threadId: channel.threadId,
          runId: run.runId,
          messages: [
            { id: crypto.randomUUID(), role: "user", content: prompt },
          ],
          tools: [],
          context: [],
          state: {},
          forwardedProps: {},
        }),
      );
    } catch (error) {
      await save(out, "submission.json", {
        outcome: "unknown-or-refused",
        error: String(sanitize(String(error))),
        resubmitted: false,
      });
      console.log(
        JSON.stringify({
          phase: "submission-unconfirmed",
          output: out,
          nextAction: "Observe these IDs; never repeat --run automatically.",
        }),
      );
    }
  }
  const deadline = Date.now() + opt.timeoutMs;
  let previous = "",
    summary: Json = { ok: false },
    observationError: string | undefined;
  while (Date.now() < deadline) {
    try {
      const base = `/api/copilotkit/threads/${encodeURIComponent(run.channel.threadId)}`;
      const [listing, conversation, replay] = await Promise.all([
        api<{ runs: Workflow[] }>("/api/multi-agent"),
        api<{ messages: Message[] }>(`${base}/messages?agentId=openduet`),
        api<{ events: ChatEvents }>(`${base}/events?agentId=openduet`),
      ]);
      const workflow = selectSiteWorkflow(listing.runs, run);
      const runError = mediaRunError(
        replay.events,
        run.channel.threadId,
        run.runId,
      );
      let messages = conversation.messages;
      let completion = assessChatCompletion(
        replay.events,
        run.channel.threadId,
        mediaReplyMessage(messages),
      );
      if (
        "runFinished" in completion &&
        completion.runFinished &&
        completion.textMessageEnded
      ) {
        messages = (
          await api<{ messages: Message[] }>(
            `${base}/messages?agentId=openduet`,
          )
        ).messages;
        completion = assessChatCompletion(
          replay.events,
          run.channel.threadId,
          mediaReplyMessage(messages),
        );
      }
      const assessment = assessSiteWorkflow(workflow, run.config);
      const upstreamAssessment = assessProductionUpstream(
        listing.runs.find((item) => item.id === run.config.upstreamWorkflowId),
        run.config,
      );
      const pendingActions =
        workflow?.tasks.flatMap((task) =>
          (task.pendingAction ?? []).map((action) => ({
            taskId: task.id,
            ...action,
          })),
        ) ?? [];
      const uncertainActions =
        workflow?.tasks.flatMap((task) =>
          (task.uncertainActions ?? []).map((callId) => ({
            taskId: task.id,
            callId,
          })),
        ) ?? [];
      const blocked =
        !!pendingActions.length ||
        !!uncertainActions.length ||
        workflow?.status === "waiting";
      summary = {
        ...assessment,
        ok:
          assessment.ok &&
          upstreamAssessment.ok &&
          completion.confirmed &&
          !runError,
        phase: runError
          ? "chat-run-error"
          : blocked
            ? "blocked-or-waiting"
            : (workflow?.status ?? "awaiting-workflow"),
        channelId: run.channel.id,
        threadId: run.channel.threadId,
        initialRunId: run.runId,
        workflowId: workflow?.id,
        sitePhase: run.config.phase ?? "diagnostic",
        upstreamWorkflowId: run.config.upstreamWorkflowId,
        upstreamAssessment,
        videoModelId: run.config.videoModelId,
        modelAmendment,
        legacyVideoModelInferred,
        pendingActions,
        uncertainActions,
        chatCompletion: completion,
        runError,
        output: out,
        reasons: workflow?.tasks
          .filter((task) => task.reason)
          .map((task) => ({ taskId: task.id, reason: task.reason })),
      };
      const state = JSON.stringify(summary);
      if (state !== previous) {
        await save(out, "workflow.json", workflow ?? null);
        await save(out, "messages.json", { messages });
        await save(out, "chat-events.json", replay);
        await save(out, "summary.json", summary);
        await appendFile(
          resolve(out, "observation.jsonl"),
          `${JSON.stringify(sanitize({ at: new Date().toISOString(), ...summary }))}\n`,
        );
        console.log(
          JSON.stringify({
            phase: summary.phase,
            workflowId: workflow?.id,
            chatFinal: completion.confirmed,
            pendingActions,
            uncertainActions,
            runError,
          }),
        );
        previous = state;
      }
      observationError = undefined;
      if (
        runError ||
        blocked ||
        (completion.confirmed &&
          workflow &&
          ["completed", "failed", "cancelled"].includes(workflow.status))
      )
        break;
    } catch (error) {
      const message = String(
        sanitize(
          error instanceof Error ? error.message : "Observation failed.",
        ),
      );
      if (message !== observationError)
        console.log(
          JSON.stringify({ phase: "observation-error", error: message }),
        );
      observationError = message;
    }
    const wait = Math.min(opt.intervalMs, deadline - Date.now());
    if (wait > 0) await new Promise((done) => setTimeout(done, wait));
  }
  summary = {
    ...summary,
    timedOut: Date.now() >= deadline,
    observationError,
    noAutomaticResumeOrResubmission: true,
  };
  await save(out, "summary.json", summary);
  console.log(
    JSON.stringify(
      {
        ok: summary.ok,
        phase: summary.phase,
        output: out,
        timedOut: summary.timedOut,
        nextAction: summary.ok
          ? "Independently inspect Docker files, all 8 frame hashes and local browser playback before sharing."
          : "Resolve recorded blockers on this workflow; --observe never resumes or resubmits.",
      },
      null,
      2,
    ),
  );
  if (!summary.ok) process.exitCode = 1;
}

if (import.meta.main)
  verifySite(process.argv.slice(2)).catch((error) => {
    console.error(
      JSON.stringify({
        ok: false,
        error: sanitize(
          error instanceof Error ? error.message : "Site verification failed.",
        ),
      }),
    );
    process.exitCode = 1;
  });
