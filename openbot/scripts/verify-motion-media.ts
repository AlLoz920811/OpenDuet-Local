import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assessChatCompletion, sanitize } from "./verify-motion-delegation";

const OUTPUT_ROOT = fileURLToPath(
  new URL("../output/motion-media-verification/", import.meta.url),
);
const MARKER = "motion-media-result:";
const TERMINAL = new Set(["completed", "failed", "cancelled"]);
type Json = Record<string, unknown>;
type MediaSpec = {
  model: string;
  prompt: string;
  maxCredits: number;
  params: Json;
  imageRole?: string;
};
export type MediaConfig = {
  maxTotalCredits: number;
  image: MediaSpec;
  video: MediaSpec;
};
type Task = {
  id: string;
  role: string;
  status: string;
  dependsOn: string[];
  attempt?: number;
  verdict?: { accepted: boolean };
  outcome?: { text: string; evidence: string[]; artifacts: string[] };
  pendingAction?: { callId: string; tool: string }[];
  uncertainActions?: string[];
  reason?: string;
};
type Workflow = {
  id: string;
  threadId: string;
  sourceRunId: string;
  status: string;
  tasks: Task[];
  events: { type: string; taskId?: string; model?: string; detail?: string }[];
};
type Message = Parameters<typeof assessChatCompletion>[2];
type ChatEvents = Parameters<typeof assessChatCompletion>[0];
type Run = {
  channel: { id: string; threadId: string };
  runId: string;
  output: string;
  config: MediaConfig;
};
type Job = {
  kind: "image" | "video";
  jobId: string;
  modelId: string;
  status: string;
  quotedCredits: number;
  outputUrl: string;
  sourceJobId?: string;
};
type Options = {
  run: boolean;
  observe?: string;
  config?: string;
  url: string;
  timeoutMs: number;
  intervalMs: number;
};

function object(value: unknown): Json {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Expected a JSON object.");
  return value as Json;
}
function number(value: unknown, label: string, min: number, max: number) {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < min ||
    value > max
  )
    throw new Error(`${label} must be between ${min} and ${max}.`);
  return value;
}
function text(value: unknown, label: string, max = 3000) {
  if (typeof value !== "string" || !value.trim() || value.length > max)
    throw new Error(`${label} is required (max ${max} characters).`);
  return value.trim();
}

/** A configuration selects quoted models, not permission to broaden a media trial. */
export function validateMediaConfig(value: unknown): MediaConfig {
  const input = object(value);
  if (
    Object.keys(input).some(
      (key) => !["maxTotalCredits", "image", "video"].includes(key),
    )
  )
    throw new Error("Unknown media configuration field.");
  const spec = (kind: "image" | "video"): MediaSpec => {
    const entry = object(input[kind]);
    if (
      Object.keys(entry).some(
        (key) =>
          !["model", "prompt", "maxCredits", "params", "imageRole"].includes(
            key,
          ),
      )
    )
      throw new Error(`Unknown ${kind} field.`);
    const params = object(entry.params ?? {});
    const reserved = new Set([
      "model",
      "prompt",
      "medias",
      "count",
      "get_cost",
      "folder_id",
      "use_unlim",
      "use_free_gens",
      "preset_id",
      "preset_session_id",
    ]);
    for (const [key, setting] of Object.entries(params)) {
      if (
        reserved.has(key) ||
        (/audio|sound|speech/i.test(key) && setting !== false) ||
        /secret|token|key|url|batch|preset/i.test(key)
      )
        throw new Error(
          `Unsupported ${kind} parameter: ${key}. This trial has one image, one silent video and no external input.`,
        );
      if (!["string", "number", "boolean"].includes(typeof setting))
        throw new Error(`Only scalar model parameters are accepted: ${key}.`);
      if (
        key === "output_format" &&
        (kind !== "image" || !["png", "jpeg", "webp"].includes(String(setting)))
      )
        throw new Error("Only a static raster image output_format is allowed.");
    }
    if (kind === "video")
      number(params.duration, "video.params.duration", 1, 10);
    if (kind === "image" && entry.imageRole !== undefined)
      throw new Error("Only video has an imageRole.");
    return {
      model: text(entry.model, `${kind}.model`, 100),
      prompt: text(entry.prompt, `${kind}.prompt`, 1400),
      maxCredits: number(entry.maxCredits, `${kind}.maxCredits`, 0, 100_000),
      params,
      ...(kind === "video"
        ? { imageRole: text(entry.imageRole, "video.imageRole", 100) }
        : {}),
    };
  };
  const image = spec("image"),
    video = spec("video");
  const maxTotalCredits = number(
    input.maxTotalCredits,
    "maxTotalCredits",
    0,
    100_000,
  );
  if (image.maxCredits + video.maxCredits > maxTotalCredits)
    throw new Error("Per-job caps exceed the configured total credit cap.");
  return { maxTotalCredits, image, video };
}

export function parseMediaOptions(args: string[]): Options {
  const opt: Options = {
    run: false,
    url: "http://127.0.0.1:3001",
    timeoutMs: 30 * 60_000,
    intervalMs: 5000,
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--run") opt.run = true;
    else if (
      [
        "--observe",
        "--config",
        "--url",
        "--timeout-ms",
        "--interval-ms",
      ].includes(arg ?? "")
    ) {
      const value = args[++i];
      if (!value || value.startsWith("--"))
        throw new Error(`Missing value for ${arg}.`);
      if (arg === "--observe") opt.observe = value;
      if (arg === "--config") opt.config = value;
      if (arg === "--url") opt.url = value;
      if (arg === "--timeout-ms")
        opt.timeoutMs = number(Number(value), "timeout-ms", 1000, 60 * 60_000);
      if (arg === "--interval-ms")
        opt.intervalMs = number(Number(value), "interval-ms", 500, 30_000);
    } else throw new Error(`Unknown option: ${arg}.`);
  }
  const url = new URL(opt.url);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  )
    throw new Error(
      "Use a loopback API origin without credentials, path, query or hash.",
    );
  opt.url = url.origin;
  if ((opt.run && opt.observe) || (opt.observe && opt.config))
    throw new Error("--observe cannot be combined with --run or --config.");
  if (opt.run && !opt.config)
    throw new Error(
      "--run requires --config with reviewed models, parameters and credit caps.",
    );
  return opt;
}

/** Exported so the observer's GET-only invariant can be tested without a live service. */
export function makeMediaApi(
  opt: Pick<Options, "url" | "run" | "observe">,
  request: (input: string, init?: RequestInit) => Promise<Response> = fetch,
) {
  return async <T>(path: string, body?: unknown): Promise<T> => {
    if (body !== undefined && (!opt.run || opt.observe))
      throw new Error("Observation and preparation are GET-only.");
    if (!path.startsWith("/api/") || path.startsWith("//"))
      throw new Error("Only local /api routes are allowed.");
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Origin: opt.url,
    };
    if (process.env.OPENDUET_SESSION_COOKIE)
      headers.Cookie = process.env.OPENDUET_SESSION_COOKIE;
    const response = await request(`${opt.url}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok)
      throw new Error(
        `${path.split("?")[0]}: HTTP ${response.status}${[401, 403].includes(response.status) ? " (authentication or permission required)" : ""}.`,
      );
    if (!response.headers.get("content-type")?.includes("application/json"))
      throw new Error("Expected a JSON API response.");
    return response.json() as Promise<T>;
  };
}

export function buildMediaPlan(config: MediaConfig) {
  const tasks = (["image", "video"] as const).map((kind) => {
    const spec = config[kind];
    const params = JSON.stringify({
      model: spec.model,
      prompt: spec.prompt,
      ...spec.params,
      count: 1,
      use_unlim: false,
    });
    const reference =
      kind === "video"
        ? ` Añade medias:[{role:${JSON.stringify(spec.imageRole)},value:jobId real de imagen}]; sourceJobId debe ser ese ID.`
        : "";
    return {
      id: kind === "image" ? "imagen" : "video",
      role: kind === "image" ? "artista" : "animador",
      objective: `Lee tu skill; usa sólo Higgsfield nativo, sin proyecto. Params como STRING JSON:${params}.${reference} Cotiza get_cost:true; envía get_cost:false una sola vez si costo<=${spec.maxCredits} créditos. Si hay job consulta ese ID; no regeneres tras error/timeout. Mantén aprobación normal, no autoaprobar.`,
      acceptance: [
        `Modelo y cotización verificados, costo<=${spec.maxCredits} créditos; UNA generación count=1, use_unlim=false.`,
        "Job real completed y URL del resultado; nunca aceptar una propuesta, job pendiente o datos inventados.",
        `outcome.evidence: una entrada ${MARKER} seguida de JSON {kind:"${kind}",jobId,modelId,status,quotedCredits,outputUrl${kind === "video" ? ",sourceJobId" : ""}}; artifacts: URL.`,
      ],
      dependsOn: kind === "image" ? [] : ["imagen"],
    };
  });
  const plan = {
    objective: `Prueba real Artista→Animador: máximo UNA imagen y UN video; total<=${config.maxTotalCredits} créditos. Sin audio, presets, batch, publicación, proyectos ni compras. Cotizar primero; conservar aprobación normal e IDs ante bloqueos.`,
    tasks,
  };
  if (
    plan.objective.length > 300 ||
    tasks.some(
      (task) =>
        task.objective.length > 900 ||
        task.acceptance.some((rule) => rule.length > 200),
    )
  )
    throw new Error(
      "Media trial plan exceeds its compact delegation budget; shorten prompts or parameters before running.",
    );
  return plan;
}

export function buildMediaPrompt(config: MediaConfig) {
  return `Llama run_multi_agent_workflow UNA VEZ con el JSON exacto siguiente. No amplíes objective/acceptance ni copies más instrucciones al DAG; los perfiles ya contienen el procedimiento. No start_task ni otro workflow. Si auth/aprobación bloquean, informa el estado y conserva IDs; no reenvíes. Devuelve workflowId, jobIds, costos y resultados reales.\n${JSON.stringify(buildMediaPlan(config))}`;
}

/** RUN_ERROR is terminal even when argument streaming failed before creating a DAG. */
export function mediaRunError(
  events:
    | (NonNullable<ChatEvents>[number] & { message?: string; code?: string })[]
    | undefined,
  threadId: string,
  originalRunId: string,
) {
  const threadEvents = (events ?? []).filter(
    (event) => (event.threadId ?? event.thread_id) === threadId,
  );
  const start = threadEvents.findLastIndex(
    (event) => event.type === "RUN_STARTED",
  );
  const started = threadEvents[start];
  const runId = started?.runId ?? started?.run_id ?? originalRunId;
  const error = threadEvents
    .slice(Math.max(0, start))
    .findLast(
      (event) =>
        event.type === "RUN_ERROR" && (event.runId ?? event.run_id) === runId,
    );
  if (!error) return undefined;
  return {
    runId,
    type: "RUN_ERROR",
    message: String(
      sanitize(error.message ?? "The agent run ended with an error."),
    ).slice(0, 500),
    code: error.code,
  };
}

export function selectMediaWorkflow(workflows: Workflow[], run: Run) {
  const candidates = workflows.filter(
    (item) => item.threadId === run.channel.threadId,
  );
  const exact = candidates.filter((item) => item.sourceRunId === run.runId);
  if (exact.length === 1) return exact[0];
  if (!exact.length && candidates.length === 1) return candidates[0];
  if (exact.length > 1 || candidates.length > 1)
    throw new Error(
      "Multiple workflows in this trial: do not choose one or resubmit automatically.",
    );
  return undefined;
}

function resultRecords(task: Task): Job[] {
  return (task.outcome?.evidence ?? []).flatMap((entry) => {
    if (!entry.startsWith(MARKER)) return [];
    try {
      return [object(JSON.parse(entry.slice(MARKER.length))) as unknown as Job];
    } catch {
      return [];
    }
  });
}
function validUrl(value: unknown) {
  try {
    const url = new URL(String(value));
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

/** This checks accepted agent evidence; it is not an independent provider query. */
export function assessMediaWorkflow(
  workflow: Workflow | undefined,
  config: MediaConfig,
) {
  const tasks = workflow?.tasks ?? [];
  const errors: string[] = [];
  const jobs: (Job & { taskId: string; role: string })[] = [];
  if (!workflow) errors.push("No workflow observed.");
  else if (workflow.status !== "completed")
    errors.push(`Workflow is ${workflow.status}.`);
  if (
    tasks.length !== 2 ||
    tasks.filter((task) => task.role === "artista").length !== 1 ||
    tasks.filter((task) => task.role === "animador").length !== 1
  )
    errors.push("Expected exactly one Artista and one Animador task.");
  const artist = tasks.find((task) => task.role === "artista"),
    animator = tasks.find((task) => task.role === "animador");
  if (
    artist?.dependsOn?.length ||
    !artist ||
    animator?.dependsOn?.length !== 1 ||
    animator.dependsOn[0] !== artist.id
  )
    errors.push("Animador must depend only on Artista.");
  for (const task of tasks) {
    const model = [...(workflow?.events ?? [])]
      .reverse()
      .find(
        (event) => event.type === "agent.started" && event.taskId === task.id,
      )?.model;
    if (task.status !== "completed" || !task.verdict?.accepted || !model)
      errors.push(`${task.role}: task/model acceptance not confirmed.`);
    const records = resultRecords(task);
    if (records.length !== 1)
      errors.push(`${task.role}: expected exactly one media result record.`);
    for (const record of records) {
      const kind = task.role === "artista" ? "image" : "video";
      jobs.push({ ...record, taskId: task.id, role: task.role });
      if (
        record.kind !== kind ||
        record.status !== "completed" ||
        !/^[a-f0-9]{8}-[a-f0-9-]{27}$/i.test(record.jobId ?? "") ||
        record.modelId !== config[kind].model ||
        !validUrl(record.outputUrl)
      )
        errors.push(
          `${task.role}: invalid, mismatched or nonterminal job evidence.`,
        );
      if (
        typeof record.quotedCredits !== "number" ||
        !Number.isFinite(record.quotedCredits) ||
        record.quotedCredits < 0 ||
        record.quotedCredits > config[kind].maxCredits
      )
        errors.push(`${task.role}: quote exceeds cap or is missing.`);
    }
  }
  const image = jobs.find((job) => job.kind === "image"),
    video = jobs.find((job) => job.kind === "video");
  if (
    !image ||
    !video ||
    image.jobId === video.jobId ||
    video.sourceJobId !== image.jobId
  )
    errors.push("Image-to-video source job continuity is not proven.");
  if (
    jobs.reduce((sum, job) => sum + job.quotedCredits, 0) >
    config.maxTotalCredits
  )
    errors.push("Total quote exceeds the configured cap.");
  return {
    ok: errors.length === 0,
    errors,
    jobs,
    evidenceSource: "accepted-task-outcomes",
    providerIndependentlyVerified: false,
  };
}

export function mediaReplyMessage(messages: Exclude<Message, undefined>[]) {
  const plain = (message: Exclude<Message, undefined>) =>
    typeof message.content === "string"
      ? message.content
      : (message.content?.map((part) => part.text ?? "").join("") ?? "");
  // A reply saying "approval needed" from a prior turn cannot close a resumed run.
  const boundary = messages.findLastIndex(
    (message) => message.role === "user" || !!message.toolCalls?.length,
  );
  return messages
    .slice(boundary + 1)
    .reverse()
    .find(
      (message) =>
        message.role === "assistant" &&
        !message.toolCalls?.length &&
        plain(message).trim(),
    );
}
function outputDirectory(path: string) {
  const out = resolve(path),
    rel = relative(OUTPUT_ROOT, out);
  if (
    rel === ".." ||
    rel.startsWith(`..\\`) ||
    rel.startsWith("../") ||
    isAbsolute(rel)
  )
    throw new Error(
      "Observe only an existing output/motion-media-verification run folder.",
    );
  return out;
}
async function save(out: string, name: string, value: unknown) {
  await mkdir(dirname(resolve(out, name)), { recursive: true });
  await writeFile(resolve(out, name), JSON.stringify(sanitize(value), null, 2));
}

export async function verifyMedia(args: string[]) {
  const opt = parseMediaOptions(args);
  if (!opt.run && !opt.observe && !opt.config) {
    console.log(
      "Prepare without generation: --config <reviewed.json>. Start exactly one trial: --run --config <reviewed.json>. Follow an existing trial using GET only: --observe output/motion-media-verification/<run>. No automatic retries, approvals or workflow resume.",
    );
    return;
  }
  const api = makeMediaApi(opt);
  let run: Run, out: string;
  if (opt.observe) {
    out = outputDirectory(opt.observe);
    run = JSON.parse(await readFile(resolve(out, "run.json"), "utf8"));
    if (!run.channel?.id || !run.channel.threadId || !run.runId)
      throw new Error(
        "run.json must identify the existing channel, thread and run.",
      );
    run.config = validateMediaConfig(run.config);
  } else {
    if (!opt.config) throw new Error("A reviewed configuration is required.");
    const config = validateMediaConfig(
      JSON.parse(await readFile(resolve(opt.config), "utf8")),
    );
    const prompt = buildMediaPrompt(config);
    const catalog = await api<{
      profiles: {
        role: string;
        tools: { name: string; ref?: string }[];
        missingSkills: string[];
        model: string;
      }[];
    }>("/api/multi-agent/models");
    const required = [
      "models_explore",
      "balance",
      "get_preferences",
      "jobs_wait",
    ];
    const readiness = ["artista", "animador"].map((role) => {
      const profile = catalog.profiles?.find((item) => item.role === role);
      const refs = profile?.tools?.map((tool) => tool.ref) ?? [];
      return {
        role,
        model: profile?.model,
        missingSkills: profile?.missingSkills ?? ["profile unavailable"],
        missingTools: [
          ...required,
          role === "artista" ? "generate_image" : "generate_video",
        ].filter((name) => !refs.includes(`higgsfield/${name}`)),
      };
    });
    if (
      readiness.some(
        (item) =>
          item.missingSkills.length || item.missingTools.length || !item.model,
      )
    )
      throw new Error(
        `Profiles are not ready: ${JSON.stringify(readiness)}. Connect Higgsfield and grant the required tools through normal app settings.`,
      );
    if (!opt.run) {
      console.log(
        JSON.stringify(
          {
            phase: "prepared",
            noJobsStarted: true,
            readiness,
            config,
            providerAuthenticationChecked: false,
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
    await save(out, "config.json", config);
    await writeFile(resolve(out, "prompt.txt"), prompt);
    const { channel } = await api<{ channel: Run["channel"] }>(
      "/api/channels",
      { agentIds: ["openduet"] },
    );
    run = { channel, runId: crypto.randomUUID(), output: out, config };
    // Persist before submission: an HTTP timeout is an unknown outcome, never a retry signal.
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
      const ack = await api<Json>("/api/copilotkit/agent/openduet/run", {
        threadId: channel.threadId,
        runId: run.runId,
        messages: [{ id: crypto.randomUUID(), role: "user", content: prompt }],
        tools: [],
        context: [],
        state: {},
        forwardedProps: {},
      });
      await save(out, "chat.ack.json", ack);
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
          nextAction: "Observe existing IDs; do not start another --run.",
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
        api<{ messages: Exclude<Message, undefined>[] }>(
          `${base}/messages?agentId=openduet`,
        ),
        api<{ events: ChatEvents }>(`${base}/events?agentId=openduet`),
      ]);
      const workflow = selectMediaWorkflow(listing.runs, run);
      const runError = mediaRunError(
        replay.events,
        run.channel.threadId,
        run.runId,
      );
      let messages = conversation.messages;
      let candidate = mediaReplyMessage(messages);
      let completion = assessChatCompletion(
        replay.events,
        run.channel.threadId,
        candidate,
      );
      if (
        "runFinished" in completion &&
        completion.runFinished &&
        completion.textMessageEnded
      ) {
        messages = (
          await api<{ messages: Exclude<Message, undefined>[] }>(
            `${base}/messages?agentId=openduet`,
          )
        ).messages;
        candidate = mediaReplyMessage(messages);
        completion = assessChatCompletion(
          replay.events,
          run.channel.threadId,
          candidate,
        );
      }
      const assessment = assessMediaWorkflow(workflow, run.config);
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
        pendingActions.length > 0 ||
        uncertainActions.length > 0 ||
        workflow?.status === "waiting";
      summary = {
        ...assessment,
        ok: assessment.ok && completion.confirmed && !runError,
        phase: runError
          ? "chat-run-error"
          : blocked
            ? "blocked-or-waiting"
            : (workflow?.status ?? "awaiting-workflow"),
        channelId: run.channel.id,
        threadId: run.channel.threadId,
        workflowId: workflow?.id,
        pendingActions,
        uncertainActions,
        reasons: workflow?.tasks
          .filter((task) => task.reason)
          .map((task) => ({ taskId: task.id, reason: task.reason })),
        chatCompletion: completion,
        runError,
        output: out,
      };
      const state = JSON.stringify(summary);
      if (state !== previous) {
        await save(out, "workflow.json", workflow ?? null);
        await save(out, "jobs.json", assessment.jobs);
        await save(out, "messages.json", { messages });
        await save(out, "chat-events.json", replay);
        await save(out, "summary.json", summary);
        await appendFile(
          resolve(out, "observation.jsonl"),
          `${JSON.stringify(sanitize({ at: new Date().toISOString(), ...summary }))}\n`,
        );
        // URLs and full prompts remain in the private evidence folder, not the console.
        console.log(
          JSON.stringify({
            phase: summary.phase,
            workflowId: workflow?.id,
            jobs: assessment.jobs.map(({ kind, jobId, status }) => ({
              kind,
              jobId,
              status,
            })),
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
        (completion.confirmed && workflow && TERMINAL.has(workflow.status))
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
        observationError,
        nextAction: summary.ok
          ? "Inspect real image and video quality; do not infer visual quality from IDs."
          : "Resolve the recorded auth/approval/provider state using this workflow and existing job IDs; --observe performs no recovery.",
      },
      null,
      2,
    ),
  );
  if (!summary.ok) process.exitCode = 1;
}

if (import.meta.main)
  verifyMedia(process.argv.slice(2)).catch((error) => {
    console.error(
      JSON.stringify({
        ok: false,
        error: sanitize(
          error instanceof Error ? error.message : "Media verification failed.",
        ),
      }),
    );
    process.exitCode = 1;
  });
