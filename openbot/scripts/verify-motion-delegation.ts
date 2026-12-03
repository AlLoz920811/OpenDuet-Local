import { createHash } from "node:crypto";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { motionRoles, motionTeamName } from "../server/src/openduet/multiagent/motion";

const OUTPUT_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../output/motion-verification",
);
const MAX_OBSERVATION_MS = 15 * 60_000;
const EXPECTED = [
  "auxiliar",
  "director",
  "guionista",
  "artista",
  "programador",
  "auditor",
];
const TERMINAL = new Set(["completed", "failed", "cancelled"]);
type Task = {
  [key: string]: unknown;
  id: string;
  role: string;
  status: string;
  attempt?: number;
  verdict?: { accepted: boolean };
  outcome?: { text: string };
};
type Workflow = {
  id: string;
  threadId: string;
  sourceRunId?: string;
  status: string;
  tasks: Task[];
  events: { at?: string; taskId?: string; type: string; model?: string }[];
};
type Message = {
  id?: string;
  role: string;
  content?: string | { text?: string }[];
  toolCalls?: { name?: string }[];
};
type ChatEvent = {
  type: string;
  runId?: string;
  run_id?: string;
  threadId?: string;
  thread_id?: string;
  messageId?: string;
  delta?: string;
  role?: string;
  outcome?: { type?: string };
};
type Run = {
  channel: { id: string; threadId: string };
  runId: string;
  output: string;
};
type Options = {
  origin: URL;
  observe?: string;
  run: boolean;
  timeoutMs: number;
  intervalMs: number;
  expectRecovery?: string;
};
type Recovery = {
  role: string;
  taskId: string;
  workflow: Workflow;
  messageIds: string[];
  baselineOutput: string;
};

export function parseOptions(args: string[]): Options {
  let address = "http://127.0.0.1:3001";
  let observe: string | undefined;
  let run = false;
  let timeoutMs = MAX_OBSERVATION_MS;
  let intervalMs = 5_000;
  let expectRecovery: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--observe") {
      observe = args[++i];
      if (!observe || observe.startsWith("--"))
        throw new Error("--observe requires an existing run directory.");
    } else if (arg === "--run") run = true;
    else if (arg === "--timeout-ms") timeoutMs = Number(args[++i]);
    else if (arg === "--interval-ms") intervalMs = Number(args[++i]);
    else if (arg === "--expect-recovery") {
      expectRecovery = args[++i];
      if (!expectRecovery || expectRecovery.startsWith("--"))
        throw new Error("--expect-recovery requires a role.");
    } else if (arg === "--url") address = args[++i] ?? "";
    else if (/^https?:\/\//.test(arg)) address = arg;
    else throw new Error(`Unsupported option: ${arg}`);
  }
  const origin = new URL(address);
  if (
    !["http:", "https:"].includes(origin.protocol) ||
    !["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname) ||
    origin.pathname !== "/" ||
    origin.username ||
    origin.password ||
    origin.search ||
    origin.hash
  ) {
    throw new Error(
      "Supply a loopback API origin without credentials, path or query.",
    );
  }
  if (run && observe)
    throw new Error(
      "--observe cannot be combined with --run; observing never starts a new run.",
    );
  if (
    expectRecovery !== undefined &&
    (!observe || !EXPECTED.includes(expectRecovery))
  ) {
    throw new Error(
      "--expect-recovery requires --observe and one of the six original roles; it never requests a retry.",
    );
  }
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1_000 ||
    timeoutMs > MAX_OBSERVATION_MS
  ) {
    throw new Error("Observation timeout must be 1000–900000 milliseconds.");
  }
  if (
    !Number.isInteger(intervalMs) ||
    intervalMs < 500 ||
    intervalMs > 30_000
  ) {
    throw new Error("Polling interval must be 500–30000 milliseconds.");
  }
  return { origin, observe, run, timeoutMs, intervalMs, expectRecovery };
}

/** Only sanitized snapshots are written; a realtime join token is never a test result. */
export function sanitize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitize);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .filter(
          ([key]) =>
            !/^(joinToken|accessToken|refreshToken|authorization|cookie|apiKey|api_key|credential[s]?|secret|token)$/i.test(
              key,
            ),
        )
        .map(([key, content]) => [key, sanitize(content)]),
    );
  if (typeof value === "string")
    return value
      .replace(/("joinToken"\s*:\s*")[^"]*(")/gi, "$1[redacted]$2")
      .replace(/Bearer\s+[A-Za-z0-9._~-]+/gi, "Bearer [redacted]");
  return value;
}

function makeApi(opt: Options) {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Origin: opt.origin.origin,
  };
  if (process.env.OPENDUET_SESSION_COOKIE)
    headers.Cookie = process.env.OPENDUET_SESSION_COOKIE;
  return async function api<T>(
    path: string,
    body?: unknown,
    timeoutMs = 30_000,
  ): Promise<T> {
    if (opt.observe && body !== undefined)
      throw new Error("Observe mode forbids POST requests.");
    const response = await fetch(`${opt.origin.origin}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers,
      redirect: "error",
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(Math.max(1, timeoutMs)),
    });
    if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
    // The run route returns a JSON acknowledgement; completion is persisted separately.
    if (!response.headers.get("content-type")?.includes("application/json")) {
      throw new Error(`${path}: expected JSON, not an SSE stream.`);
    }
    return response.json() as Promise<T>;
  };
}

function outputDirectory(path: string) {
  const out = resolve(path);
  const rel = relative(OUTPUT_ROOT, out);
  if (!rel || rel.startsWith("..") || isAbsolute(rel))
    throw new Error("Use a run directory inside output/motion-verification.");
  return out;
}

async function save(out: string, file: string, value: unknown) {
  await writeFile(resolve(out, file), JSON.stringify(sanitize(value), null, 2));
}

async function sanitizeExistingAck(out: string) {
  try {
    const raw = await readFile(resolve(out, "chat.sse"), "utf8");
    const ack = JSON.parse(raw);
    await save(out, "chat.sse", ack);
    await save(out, "chat.ack.json", ack);
  } catch (error) {
    if ((error as { code?: string }).code !== "ENOENT")
      throw new Error(
        "Could not safely sanitize the previous acknowledgement.",
      );
  }
}

function messageText(message: Message) {
  return typeof message.content === "string"
    ? message.content
    : Array.isArray(message.content)
      ? message.content.map((part) => part.text ?? "").join("")
      : "";
}

function replyMessage(
  messages: Message[],
  excludedIds: readonly string[] = [],
) {
  let lastDelegation = -1;
  for (let index = 0; index < messages.length; index++) {
    if (
      messages[index].toolCalls?.some((call) =>
        ["run_multi_agent_workflow", "resume_multi_agent_workflow"].includes(
          call.name ?? "",
        ),
      )
    )
      lastDelegation = index;
  }
  // A late reply from the previous retry may not have reached its saved snapshot.
  // Require a new delegation message, not merely a previously unseen reply ID.
  if (
    excludedIds.length &&
    (lastDelegation < 0 ||
      excludedIds.includes(messages[lastDelegation].id ?? ""))
  )
    return undefined;
  const final = messages
    .slice(lastDelegation + 1)
    .filter(
      (message) =>
        message.role === "assistant" &&
        !excludedIds.includes(message.id ?? "") &&
        !message.toolCalls?.length &&
        messageText(message).trim(),
    )
    .at(-1);
  return final;
}

/** Text selection only; persistence can be a fragment until assessChatCompletion confirms it. */
export function finalReply(
  messages: Message[],
  excludedIds: readonly string[] = [],
) {
  const message = replyMessage(messages, excludedIds);
  return message ? messageText(message) : "";
}

export function assessChatCompletion(
  events: ChatEvent[] | undefined,
  threadId: string,
  message: Message | undefined,
) {
  const content = message ? messageText(message) : "";
  const base = {
    source: "persisted-agui-events",
    messageId: message?.id,
    fragmentPersisted: content.trim().length > 0,
    persistedChars: content.length,
  };
  if (!events)
    return {
      ...base,
      confirmed: false,
      reason: "Event replay unavailable; persisted text may be a fragment.",
    };
  if (!message?.id || !content.trim())
    return {
      ...base,
      confirmed: false,
      reason: "No new assistant text is persisted.",
    };
  const scoped = events.filter(
    (event) => (event.threadId ?? event.thread_id) === threadId,
  );
  const startIndex = scoped.findLastIndex(
    (event) =>
      event.type === "TEXT_MESSAGE_START" &&
      event.messageId === message.id &&
      event.role === "assistant",
  );
  const runId =
    startIndex >= 0
      ? (scoped[startIndex].runId ?? scoped[startIndex].run_id)
      : undefined;
  if (!runId)
    return {
      ...base,
      confirmed: false,
      reason: "The persisted reply has no matching text-start event.",
    };
  const belongs = (event: ChatEvent) => (event.runId ?? event.run_id) === runId;
  const endIndex = scoped.findIndex(
    (event, index) =>
      index > startIndex &&
      belongs(event) &&
      event.type === "TEXT_MESSAGE_END" &&
      event.messageId === message.id,
  );
  const finishIndex =
    endIndex >= 0
      ? scoped.findIndex(
          (event, index) =>
            index > endIndex && belongs(event) && event.type === "RUN_FINISHED",
        )
      : -1;
  const runStarted = scoped
    .slice(0, startIndex)
    .some((event) => belongs(event) && event.type === "RUN_STARTED");
  const errored = scoped.some(
    (event) => belongs(event) && event.type === "RUN_ERROR",
  );
  const interrupted =
    finishIndex >= 0 && scoped[finishIndex].outcome?.type === "interrupt";
  const deltas =
    endIndex >= 0
      ? scoped
          .slice(startIndex + 1, endIndex)
          .filter(
            (event) =>
              belongs(event) &&
              event.type === "TEXT_MESSAGE_CONTENT" &&
              event.messageId === message.id &&
              typeof event.delta === "string",
          )
      : [];
  const stream = deltas.map((event) => event.delta).join("");
  const persistedMatchesStream = deltas.length > 0 && content === stream;
  const confirmed =
    runStarted &&
    endIndex >= 0 &&
    finishIndex >= 0 &&
    !errored &&
    !interrupted &&
    persistedMatchesStream;
  return {
    ...base,
    runId,
    confirmed,
    runStarted,
    textMessageEnded: endIndex >= 0,
    runFinished: finishIndex >= 0,
    errored,
    interrupted,
    persistedMatchesStream,
    streamChars: stream.length,
    deltaCount: deltas.length,
    contentSha256: confirmed
      ? createHash("sha256").update(content).digest("hex")
      : undefined,
    reason: confirmed
      ? "Matching RUN_FINISHED and TEXT_MESSAGE_END; persisted reply equals the completed text stream."
      : "Waiting for matching run/text terminal events and the complete persisted reply.",
  };
}

export function shouldFinishObservation(
  workflow: Workflow | undefined,
  reply: string,
  recovery?: { requested: boolean; started: boolean },
) {
  return (
    !!workflow &&
    TERMINAL.has(workflow.status) &&
    reply.trim().length > 0 &&
    (!recovery || recovery.requested || recovery.started)
  );
}

function canonical(value: unknown): string {
  function sorted(item: unknown): unknown {
    if (Array.isArray(item)) return item.map(sorted);
    if (item && typeof item === "object")
      return Object.fromEntries(
        Object.entries(item)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, content]) => [key, sorted(content)]),
      );
    return item;
  }
  return JSON.stringify(sorted(value));
}

export function recoveryBaseline(
  workflow: Workflow | undefined,
  role: string,
  messages: Message[],
  baselineOutput: string,
): Recovery {
  const target = workflow?.tasks.filter((task) => task.role === role);
  if (
    workflow?.status !== "failed" ||
    target?.length !== 1 ||
    target[0].status !== "failed"
  ) {
    throw new Error(
      "Recovery requires a saved failed workflow and exactly one failed target task.",
    );
  }
  if (
    workflow.tasks.length !== EXPECTED.length ||
    workflow.tasks.some(
      (task) =>
        task.id !== target[0].id &&
        (task.status !== "completed" || task.verdict?.accepted !== true),
    )
  ) {
    throw new Error(
      "All five non-target tasks must already be completed and accepted.",
    );
  }
  if (messages.some((message) => !message.id))
    throw new Error(
      "Saved message IDs are required to distinguish the recovery reply from the original failure.",
    );
  return {
    role,
    taskId: target[0].id,
    workflow: structuredClone(workflow),
    messageIds: messages.map((message) => message.id as string),
    baselineOutput,
  };
}

export function assessRecovery(
  baseline: Recovery,
  current: Workflow | undefined,
) {
  const violations: string[] = [];
  if (!current)
    return {
      ok: false,
      requested: false,
      started: false,
      preserved: false,
      violations: ["Original workflow is absent."],
    };
  if (
    current.id !== baseline.workflow.id ||
    current.threadId !== baseline.workflow.threadId ||
    current.sourceRunId !== baseline.workflow.sourceRunId
  ) {
    violations.push(
      "Workflow identity changed; recovery must reuse the original workflow.",
    );
  }
  if (
    canonical(current.tasks.map((task) => [task.id, task.role])) !==
    canonical(baseline.workflow.tasks.map((task) => [task.id, task.role]))
  ) {
    violations.push("The task roster changed.");
  }
  for (const previous of baseline.workflow.tasks.filter(
    (task) => task.id !== baseline.taskId,
  )) {
    const present = current.tasks.find((task) => task.id === previous.id);
    if (canonical(previous) !== canonical(present))
      violations.push(`Completed task changed: ${previous.id}.`);
  }
  const eventCount = baseline.workflow.events.length;
  if (
    canonical(current.events.slice(0, eventCount)) !==
    canonical(baseline.workflow.events)
  )
    violations.push("Original event history changed.");
  const added = current.events.slice(eventCount);
  if (added.some((event) => event.taskId && event.taskId !== baseline.taskId))
    violations.push(
      "A non-target task emitted new execution/evaluation events.",
    );
  const requested = added.some(
    (event) =>
      event.type === "task.retry_requested" && event.taskId === baseline.taskId,
  );
  const started = added.some(
    (event) =>
      event.type === "agent.started" && event.taskId === baseline.taskId,
  );
  const target = current.tasks.find((task) => task.id === baseline.taskId);
  const preserved = violations.length === 0;
  return {
    ok:
      preserved &&
      requested &&
      started &&
      target?.status === "completed" &&
      target.verdict?.accepted === true,
    requested,
    started,
    preserved,
    violations,
  };
}

/** Recovery reports get a new directory; the original failed report is never overwritten. */
export async function prepareRecoveryObservation(
  out: string,
  run: Run,
  role: string,
) {
  const workflows: Workflow[] = JSON.parse(
    await readFile(resolve(out, "workflows.json"), "utf8"),
  );
  const savedMessages: { messages: Message[] } = JSON.parse(
    await readFile(resolve(out, "messages.json"), "utf8"),
  );
  const baseline = recoveryBaseline(
    selectWorkflow(workflows, run),
    role,
    savedMessages.messages,
    out,
  );
  // Optional GET-only capture made before requesting the next retry. This keeps
  // late replies from a prior observation timeout out of the next result.
  try {
    const captured: { threadId: string; messageIds: string[] } = JSON.parse(
      await readFile(resolve(out, "recovery-message-ids.json"), "utf8"),
    );
    if (
      captured.threadId !== run.channel.threadId ||
      !Array.isArray(captured.messageIds) ||
      captured.messageIds.some((id) => typeof id !== "string")
    ) {
      throw new Error(
        "The captured pre-retry message IDs do not match this thread.",
      );
    }
    baseline.messageIds = [
      ...new Set([...baseline.messageIds, ...captured.messageIds]),
    ];
  } catch (error) {
    if ((error as { code?: string }).code !== "ENOENT") throw error;
  }
  const destination = resolve(
    out,
    `recovery-${new Date().toISOString().replace(/[:.]/g, "-")}-${crypto.randomUUID().slice(0, 8)}`,
  );
  await mkdir(resolve(destination, "baseline"), { recursive: true });
  for (const file of [
    "run.json",
    "summary.json",
    "workflows.json",
    "messages.json",
    "reply.txt",
    "observation.jsonl",
    "profiles.json",
    "chat.ack.json",
    "chat.sse",
    "recovery-message-ids.json",
  ]) {
    try {
      const contents = await readFile(resolve(out, file), "utf8");
      const clean =
        file.endsWith(".json") || file === "chat.sse"
          ? JSON.stringify(sanitize(JSON.parse(contents)), null, 2)
          : String(sanitize(contents));
      await writeFile(resolve(destination, "baseline", file), clean, {
        flag: "wx",
      });
    } catch (error) {
      if ((error as { code?: string }).code !== "ENOENT") throw error;
    }
  }
  await save(destination, "recovery-baseline.json", baseline);
  await save(destination, "run.json", {
    ...run,
    output: destination,
    baselineOutput: out,
    expectedRecoveryRole: role,
  });
  return { out: destination, baseline };
}

export function selectWorkflow(runs: Workflow[], run: Run) {
  const matching = runs.filter(
    (workflow) =>
      workflow.threadId === run.channel.threadId &&
      EXPECTED.every((role) =>
        workflow.tasks.some((task) => task.role === role),
      ),
  );
  const exact = matching.filter(
    (workflow) => workflow.sourceRunId === run.runId,
  );
  if (exact.length === 1) return exact[0];
  if (matching.length === 1) return matching[0];
  if (matching.length > 1)
    throw new Error(
      "Multiple matching workflows exist; inspect their sourceRunId rather than guessing.",
    );
  return undefined;
}

export function assessWorkflow(workflow: Workflow | undefined, reply: string) {
  const models =
    workflow?.tasks.map((task) => ({
      id: task.id,
      role: task.role,
      status: task.status,
      attempt: task.attempt,
      accepted: task.verdict?.accepted === true,
      model: [...workflow.events]
        .reverse()
        .find(
          (event) => event.taskId === task.id && event.type === "agent.started",
        )?.model,
    })) ?? [];
  const accepted =
    !!workflow &&
    workflow.status === "completed" &&
    workflow.tasks.length === EXPECTED.length &&
    EXPECTED.every(
      (role) =>
        workflow.tasks.filter((task) => task.role === role).length === 1,
    ) &&
    models.every(
      (task) =>
        task.status === "completed" &&
        task.accepted &&
        typeof task.model === "string" &&
        task.model.length > 0,
    );
  return {
    accepted,
    tasks: models,
    replyPersisted: reply.trim().length > 0,
    ok: accepted && reply.trim().length > 0,
  };
}

const PROMPT = `Prueba controlada del equipo ${motionTeamName}. Coordina mediante run_multi_agent_workflow un único DAG con seis tareas, usando los perfiles Auxiliar, Director, Guionista, Artista, Programador y Auditor. No uses start_task ni bots genéricos.
El encargo es sólo una propuesta técnica breve, no una producción: un sitio cinematográfico ficticio con frame1 bosque vacío, frame2 el mismo bosque con una persona junto al árbol, frame3 el bosque vacío idéntico al frame1. Son referencias hipotéticas, no hay archivos existentes.
Auxiliar enumera las tres referencias hipotéticas suministradas, identificando que no son archivos; Director depende de Auxiliar y define las invariantes y encargo; Guionista depende de Director y define tres capítulos con intervalos contiguos de scroll y extremos coherentes; Artista depende de Guionista y propone cómo mantener cámara y luz; Programador depende de Guionista y Artista y propone pseudocódigo para scroll reversible sin estados vacíos; Auditor depende de todos y comprueba las propuestas recibidas, enumerando cualquier incoherencia.
Cada perfil debe leer su skill asignada pertinente mediante motion_read_skill antes de responder. Su entregable es texto de máximo 180 palabras, con evidencia del contrato leído; no deben guardar archivos, ejecutar comandos ni inventar imágenes o resultados de rendimiento. Los criterios de aceptación deben evaluar exclusivamente estas propuestas, no exigir un sitio construido, renders o pruebas en dispositivos. No generes medios, no publiques, no contactes a nadie, no crees recursos. Devuelve el workflowId, estado final, roles/modelos utilizados y el resumen del Auditor. Si una tarea espera permisos o falla, informa el estado real sin repetir efectos.`;

export async function verify(args: string[]) {
  const opt = parseOptions(args);
  if (!opt.run && !opt.observe) {
    console.log(
      "Use --observe output/motion-verification/<run> to follow an existing run with GET only. Add --expect-recovery auditor to preserve the failed report and verify a separately requested retry of only that task. It does not request recovery. Use --run only to authorize a new real model test (consumes tokens). Optional: --url http://127.0.0.1:3001.",
    );
    return;
  }
  const api = makeApi(opt);
  let run: Run;
  let out: string;
  let recovery: Recovery | undefined;
  if (opt.observe) {
    out = outputDirectory(opt.observe);
    await sanitizeExistingAck(out);
    run = JSON.parse(await readFile(resolve(out, "run.json"), "utf8"));
    if (!run.channel?.id || !run.channel.threadId || !run.runId)
      throw new Error(
        "run.json does not identify an existing channel, thread and run.",
      );
    if (opt.expectRecovery) {
      const prepared = await prepareRecoveryObservation(
        out,
        run,
        opt.expectRecovery,
      );
      out = prepared.out;
      recovery = prepared.baseline;
      console.log(
        JSON.stringify({
          phase: "recovery-observation",
          role: recovery.role,
          workflowId: recovery.workflow.id,
          baselineOutput: recovery.baselineOutput,
          output: out,
          startsNewExecution: false,
        }),
      );
    }
  } else {
    out = resolve(OUTPUT_ROOT, new Date().toISOString().replace(/[:.]/g, "-"));
    await mkdir(out, { recursive: true });
    const catalog = await api<{ profiles: unknown[] }>(
      "/api/multi-agent/models",
    );
    if (catalog.profiles?.length !== motionRoles.length)
      throw new Error(
        `The running API must expose ${motionRoles.length} ${motionTeamName} profiles before testing.`,
      );
    await save(out, "profiles.json", catalog.profiles);
    const { channel } = await api<{ channel: Run["channel"] }>(
      "/api/channels",
      { agentIds: ["openduet"] },
    );
    run = { channel, runId: crypto.randomUUID(), output: out };
    await save(out, "run.json", run);
    const ack = await api<Record<string, unknown>>(
      "/api/copilotkit/agent/openduet/run",
      {
        threadId: channel.threadId,
        runId: run.runId,
        messages: [{ id: crypto.randomUUID(), role: "user", content: PROMPT }],
        tools: [],
        context: [],
        state: {},
        forwardedProps: {},
      },
    );
    await save(out, "chat.ack.json", ack);
    console.log(
      JSON.stringify({
        phase: "acknowledged",
        channelId: channel.id,
        threadId: channel.threadId,
        output: out,
        completed: false,
      }),
    );
  }
  const deadline = Date.now() + opt.timeoutMs;
  let lastState = "";
  let summary: Record<string, unknown> = {};
  let lastWorkflows: Workflow[] = [];
  let lastMessages: Message[] = [];
  let lastChatEvents: ChatEvent[] | undefined;
  let observationError: string | undefined;
  while (Date.now() < deadline) {
    try {
      const [listing, conversation, replay] = await Promise.all([
        api<{ runs: Workflow[] }>(
          "/api/multi-agent",
          undefined,
          Math.min(20_000, deadline - Date.now()),
        ),
        api<{ messages: Message[] }>(
          `/api/copilotkit/threads/${encodeURIComponent(run.channel.threadId)}/messages?agentId=openduet`,
          undefined,
          Math.min(20_000, deadline - Date.now()),
        ),
        api<{ events: ChatEvent[] }>(
          `/api/copilotkit/threads/${encodeURIComponent(run.channel.threadId)}/events?agentId=openduet`,
          undefined,
          Math.min(20_000, deadline - Date.now()),
        ).catch(() => undefined),
      ]);
      if (!Array.isArray(listing.runs) || !Array.isArray(conversation.messages))
        throw new Error("Unexpected workflow/message API schema.");
      lastWorkflows = listing.runs.filter(
        (workflow) => workflow.threadId === run.channel.threadId,
      );
      lastMessages = conversation.messages;
      lastChatEvents = Array.isArray(replay?.events)
        ? replay.events
        : undefined;
      let candidate = replyMessage(lastMessages, recovery?.messageIds);
      let chatCompletion = assessChatCompletion(
        lastChatEvents,
        run.channel.threadId,
        candidate,
      );
      if (
        "runFinished" in chatCompletion &&
        chatCompletion.runFinished &&
        chatCompletion.textMessageEnded
      ) {
        // Re-read AFTER terminal evidence; a concurrently fetched message may still
        // contain an earlier streaming fragment. No timing heuristic proves completion.
        const settled = await api<{ messages: Message[] }>(
          `/api/copilotkit/threads/${encodeURIComponent(run.channel.threadId)}/messages?agentId=openduet`,
          undefined,
          Math.min(20_000, deadline - Date.now()),
        );
        if (!Array.isArray(settled.messages))
          throw new Error("Unexpected settled-message API schema.");
        lastMessages = settled.messages;
        candidate = replyMessage(lastMessages, recovery?.messageIds);
        chatCompletion = assessChatCompletion(
          lastChatEvents,
          run.channel.threadId,
          candidate,
        );
      }
      const workflow = recovery
        ? lastWorkflows.find((item) => item.id === recovery.workflow.id)
        : selectWorkflow(lastWorkflows, run);
      const fragment = candidate ? messageText(candidate) : "";
      const reply = chatCompletion.confirmed ? fragment : "";
      const assessment = assessWorkflow(workflow, reply);
      const recoveryAssessment = recovery
        ? assessRecovery(recovery, workflow)
        : undefined;
      summary = {
        ...assessment,
        ok: assessment.ok && (!recoveryAssessment || recoveryAssessment.ok),
        recovery: recoveryAssessment,
        baselineOutput: recovery?.baselineOutput,
        replyFragmentPersisted: chatCompletion.fragmentPersisted,
        replyIsFinal: chatCompletion.confirmed,
        chatCompletion,
        channelId: run.channel.id,
        threadId: run.channel.threadId,
        workflowId: workflow?.id,
        status: workflow?.status ?? "awaiting-workflow",
        output: out,
      };
      const state = JSON.stringify({
        workflowId: workflow?.id,
        status: summary.status,
        tasks: assessment.tasks,
        replyPersisted: assessment.replyPersisted,
        recovery: recoveryAssessment,
        chatCompletion,
      });
      if (state !== lastState) {
        const update = {
          at: new Date().toISOString(),
          phase: "observed",
          ...JSON.parse(state),
        };
        console.log(JSON.stringify(update));
        await appendFile(
          resolve(out, "observation.jsonl"),
          `${JSON.stringify(sanitize(update))}\n`,
        );
        await save(out, "workflows.json", lastWorkflows);
        await save(out, "messages.json", { messages: lastMessages });
        await save(out, "summary.json", summary);
        await save(out, "chat-completion.json", chatCompletion);
        await writeFile(
          resolve(out, "reply.partial.txt"),
          String(sanitize(fragment)),
        );
        lastState = state;
      }
      observationError = undefined;
      if (recoveryAssessment?.violations.length) break;
      // Queueing the parent reply may take longer than the specialist run. Keep
      // observing within the existing global deadline, with no extra grace cutoff.
      if (shouldFinishObservation(workflow, reply, recoveryAssessment)) break;
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Observation failed.";
      if (message !== observationError)
        console.log(
          JSON.stringify({ phase: "observation-error", error: message }),
        );
      observationError = message;
    }
    const wait = Math.min(opt.intervalMs, deadline - Date.now());
    if (wait > 0) await new Promise((done) => setTimeout(done, wait));
  }
  const workflow = recovery
    ? lastWorkflows.find((item) => item.id === recovery.workflow.id)
    : selectWorkflow(lastWorkflows, run);
  const candidate = replyMessage(lastMessages, recovery?.messageIds);
  const chatCompletion = assessChatCompletion(
    lastChatEvents,
    run.channel.threadId,
    candidate,
  );
  const fragment = candidate ? messageText(candidate) : "";
  const reply = chatCompletion.confirmed ? fragment : "";
  const assessment = assessWorkflow(workflow, reply);
  const recoveryAssessment = recovery
    ? assessRecovery(recovery, workflow)
    : undefined;
  const timedOut = Date.now() >= deadline;
  summary = {
    ...assessment,
    ok:
      assessment.ok &&
      !observationError &&
      (!recoveryAssessment || recoveryAssessment.ok),
    recovery: recoveryAssessment,
    baselineOutput: recovery?.baselineOutput,
    replyFragmentPersisted: chatCompletion.fragmentPersisted,
    replyIsFinal: chatCompletion.confirmed,
    chatCompletion,
    channelId: run.channel.id,
    threadId: run.channel.threadId,
    workflowId: workflow?.id,
    status: workflow?.status ?? "awaiting-workflow",
    timedOut,
    observationError,
    output: out,
  };
  await save(out, "workflows.json", lastWorkflows);
  await save(out, "messages.json", { messages: lastMessages });
  await save(out, "summary.json", summary);
  await save(out, "chat-completion.json", chatCompletion);
  await writeFile(
    resolve(out, "reply.partial.txt"),
    String(sanitize(fragment)),
  );
  await writeFile(resolve(out, "reply.txt"), String(sanitize(reply)));
  console.log(JSON.stringify(summary, null, 2));
  if (!summary.ok) process.exitCode = 1;
}

if (import.meta.main)
  verify(process.argv.slice(2)).catch((error) => {
    console.error(
      JSON.stringify({
        ok: false,
        error: error instanceof Error ? error.message : "Verification failed.",
      }),
    );
    process.exitCode = 1;
  });
