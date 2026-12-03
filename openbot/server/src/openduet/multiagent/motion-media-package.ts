import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { receiptAssets } from "@openbot/shared/creative-media";
import { avatarCdn } from "./avatar-video";
import { expiredQuote } from "./avatar-plan";
import { z } from "zod";
import type { HeadlessTool } from "@openbot/toolkit/headless-tools";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { ApprovalRefusedError } from "../../approvals/types";
import { isApprovalRecheck } from "../../approvals/service";
import { PERSON_INITIATOR } from "../../audit";
import {
  creativeCategories, creativeMediaTool, creativeModelOrders, CreativeMediaUnavailable,
  type CreativeMediaRequest, type CreativeModelOrder, validCreativeInputs, waveCreativeAssetUrl,
} from "../../plugins/creative-media-models";
import { McpServerError } from "../../plugins/mcp";
import { taskIn, WorkflowWaiting, WorkflowUnavailable, type Outcome, type TaskState } from "./contracts";
import type { Scope, WorkflowStore } from "./store";
import { creativeVideoCheck, creativeVideoPath, creativeVideoTarget, creativeVideoUrl, prepareCreativeVideo,
  videoDeliveryReceipt, videoDeliveryText, type VideoDeliveryReceipt, type VideoSource, type VideoTarget } from "./creative-video-delivery";
import { decodedToolResult, failureFields } from "../failure-summary";
import type { Services } from "./avatar-runner";
import type { AgentInput } from "./engine";
import { mediaCheckpoint } from "./media-checkpoint";
import { receiptObject } from "./receipt";

type Send = (ref: string, args: Record<string, unknown>, question?: string) =>
  Promise<{ text: string; isError: boolean }>;

export type CreativePackageServices = {
  send: Send;
  granted: ReadonlySet<string>;
  pollMs?: number;
  verifyAsset?: (url: string, signal: AbortSignal) => Promise<boolean>;
  prepareVideo?: (workflow: string, task: string, source: VideoSource, target: VideoTarget, signal: AbortSignal) => Promise<VideoDeliveryReceipt>;
};

export function creativePackageServices(services: Services, granted: ReadonlySet<string>): CreativePackageServices {
  return { granted,
    prepareVideo: (workflow, task, source, target, signal) => prepareCreativeVideo(services.scope, workflow, task, source, target, signal),
    verifyAsset: async (url, signal) => {
    const response = await fetch(url, { method: "HEAD", redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) }).catch(() => undefined);
    const mediaType = /^(?:audio|video|image)\/|^application\/octet-stream(?:;|$)/i;
    if (response?.ok && mediaType.test(response.headers.get("content-type") ?? "")) return true;
    signal.throwIfAborted();
    // Some CDN connections refuse HEAD or fail to fall back to IPv4 in this process.
    // Probe one byte from the same HTTPS asset, without following redirects.
    try {
      const windows = process.platform === "win32";
      const proc = Bun.spawn([windows ? "curl.exe" : "curl", "-4", "--proto", "=https",
        "--range", "0-0", "--max-time", "8", "--max-filesize", "1048576", "--fail", "--silent",
        "--output", windows ? "NUL" : "/dev/null", "--write-out", "%{http_code} %{content_type}", url],
        { stdout: "pipe", stderr: "ignore", windowsHide: true, signal });
      const [code, metadata] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
      const match = /^(?:200|206)\s+(.+)$/.exec(metadata.trim());
      return code === 0 && !!match && mediaType.test(match[1]!);
    } catch {
      signal.throwIfAborted();
      return false;
    }
  }, send: (ref, args, creativeMediaQuestion) => services.plugins.callTool({
    ref, args, creativeMediaQuestion, ...(ref === "wavespeed/api_quote" ||
      (ref === "higgsfield/generate_video" && !creativeMediaQuestion) ? { creativeMediaPreflight: true as const } : {}),
    botId: services.scope.botId, actorId: services.scope.ownerId,
    mediaThreadId: services.scope.threadId, initiator: PERSON_INITIATOR,
  }) };
}

const quoteSchema = z.discriminatedUnion("stage", [
  z.object({ stage: z.literal("unavailable") }),
  z.object({ stage: z.literal("quoted"), usd: z.number().nonnegative().finite().nullable(), at: z.number().int(), funded: z.boolean().optional(),
    credits: z.number().positive().finite().optional(), ref: z.string().regex(/^quote:[A-Za-z0-9_-]{1,200}$/).optional() }),
]);
type Quote = z.infer<typeof quoteSchema>;
const actionSchema = z.strictObject({ index: z.number().int().nonnegative(), model: z.string().min(1) });
const predictionId = z.string().regex(/^[a-zA-Z0-9_-]{1,120}$/);
const assets = z.array(z.url({ protocol: /^https$/ }).max(4_000)).max(8);
const predictionStates = z.enum(["created", "pending", "queued", "processing", "running", "completed", "succeeded", "failed", "cancelled", "canceled", "timeout", "deleted"]);
const predictionSchema = z.object({
  id: predictionId, model: z.string().optional(), status: predictionStates,
  outputs: assets.optional(), error: z.unknown().optional(),
});
type Prediction = z.infer<typeof predictionSchema>;
const nativeVoice = z.object({ file: z.string().min(1), mimeType: z.literal("audio/mpeg"), size: z.number().positive() });

function readData(raw: string) {
  const value = receiptObject({ id: "read", name: creativeMediaTool, args: {}, state: "completed", result: raw });
  return value?.data ?? value;
}
function money(raw: string) {
  const schema = z.object({
    price: z.number().finite().nonnegative(),
    discounted_price: z.number().finite().nonnegative().optional(),
    currency: z.literal("USD").optional(),
  });
  const price = schema.safeParse(readData(raw)).data;
  return price && (price.discounted_price ?? price.price);
}
const confirmedRejection = (error: unknown) => error instanceof McpServerError &&
  error.status !== undefined && [401, 402, 404, 429].includes(error.status);
const providerFailure = (error: unknown) => error instanceof HeadlessToolSuspension || error instanceof ApprovalRefusedError;

async function quoteOrder(order: CreativeModelOrder, service: CreativePackageServices): Promise<Quote> {
  if (!service.granted.has(order.ref)) return { stage: "unavailable" };
  if (order.ref === "higgsfield/generate_video") {
    if (!service.granted.has("higgsfield/job_status")) return { stage: "unavailable" };
    const result = await service.send(order.ref, { params: JSON.stringify(order.input) });
    if (result.isError || /\bsubmitted\s+\d+\s+jobs?\b/i.test(result.text)) return { stage: "unavailable" };
    const quoted = /^Cost preflight for seedance_2_5:\s*[\d.]+ credits?\s*\(([\d.]+) exact\)\. No job submitted\./im.exec(result.text);
    const ref = /^quote_ref (quote:[A-Za-z0-9_-]{1,200}):/m.exec(result.text)?.[1];
    const credits = Number(quoted?.[1]);
    return ref && Number.isFinite(credits) && credits > 0
      ? { stage: "quoted", usd: null, ref, credits, at: Date.now() } : { stage: "unavailable" };
  }
  const wave = order.ref === "wavespeed/run_model";
  const read = wave ? "wavespeed/api_quote" : "elevenlabs-cli/list_models";
  if (!service.granted.has(read) || (wave && !service.granted.has("wavespeed/api_result")))
    return { stage: "unavailable" };
  const result = await service.send(read, wave ? { model: order.model, input: order.input } : {});
  if (result.isError) return { stage: "unavailable" };
  if (!wave) {
    const models = z.array(z.object({ id: z.string() })).safeParse(JSON.parse(result.text)).data;
    return models?.some(model => model.id === order.model)
      ? { stage: "quoted", usd: null, at: Date.now() } : { stage: "unavailable" };
  }
  const usd = money(result.text);
  if (usd === undefined) return { stage: "unavailable" };
  const balance = failureFields(decodedToolResult(result.text)).available_balance;
  return { stage: "quoted", usd, at: Date.now(), ...(typeof balance === "number" ? { funded: balance >= usd } : {}) };
}

export function motionPackageTool(
  service: CreativePackageServices,
  task: TaskState,
  request: CreativeMediaRequest | undefined,
  nested: boolean,
): HeadlessTool {
  return {
    definition: { name: creativeMediaTool, description: "Prepara y ejecuta la generación autorizada con un modelo compatible.", parameters: { type: "object" } },
    async execute(args, { signal }) {
      if (nested || !request) throw new Error("La acción se ejecuta desde la autorización de este trabajo.");
      const { index, model } = actionSchema.parse(args);
      const order = creativeModelOrders(request)[index];
      const entry = task.checkpoint?.calls.find(call => call.id === "package-quote-" + index && call.state === "completed");
      const quote = entry?.result ? quoteSchema.parse(JSON.parse(entry.result)) : undefined;
      if (!order || order.model !== model || quote?.stage !== "quoted")
        throw new Error("No encontré una cotización válida para esta generación.");
      signal.throwIfAborted();
      const updated = isApprovalRecheck() || quote.ref ? quote : await quoteOrder(order, service).catch(error => {
        if (providerFailure(error)) throw error;
        return { stage: "unavailable" as const };
      });
      signal.throwIfAborted();
      if (updated.stage !== "quoted" || updated.funded === false)
        return JSON.stringify({ rejected: true, reason: "unavailable" });
      if (updated.usd !== quote.usd)
        return JSON.stringify({ rejected: true, reason: "price_changed" });
      const price = quote.credits !== undefined ? "por " + quote.credits + " créditos" : quote.usd === null ? "según el consumo de la cuenta de voz"
        : "por un importe estimado de USD " + quote.usd.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
      const question = "¿Autorizas usar el servicio de " + creativeCategories[request.kind] + " " + price + "?";
      try {
        if (order.ref === "higgsfield/generate_video" && !quote.ref)
          throw new Error("Falta el identificador de la cotización del video.");
        const reply = await service.send(order.ref, order.ref === "wavespeed/run_model"
          ? { model, input: order.input, wait_seconds: 0 }
          : quote.ref ? { params: JSON.stringify({ model, ref: quote.ref }) } : order.input, question);
        if (reply.isError && quote.ref && expiredQuote(reply.text, quote.ref))
          return JSON.stringify({ rejected: true, reason: "quote_expired" });
        // A generic error may be returned after the write. Preserve it for reconciliation.
        return reply.isError ? JSON.stringify({ unconfirmed: true }) : reply.text;
      } catch (error) {
        if (confirmedRejection(error)) return JSON.stringify({ rejected: true, reason: "provider_rejected" });
        throw error;
      }
    },
  };
}

function prediction(raw: string, model: string) {
  const value = failureFields(decodedToolResult(raw));
  const parsed = predictionSchema.safeParse(value.data ?? value).data;
  return parsed && (!parsed.model || parsed.model === model) ? parsed : undefined;
}

async function waitForPackagePrediction(
  initial: Prediction, order: CreativeModelOrder, service: CreativePackageServices, signal: AbortSignal,
) {
  let observed = initial;
  const until = Date.now() + 40_000;
  do {
    signal.throwIfAborted();
    if (observed.status === "completed" || observed.status === "succeeded" ||
        ["failed", "cancelled", "canceled", "timeout", "deleted"].includes(observed.status))
      return observed;
    try {
      const reply = await service.send("wavespeed/api_result", { id: initial.id });
      const next = !reply.isError && prediction(reply.text, order.model);
      if (next && next.id === initial.id) observed = next;
    } catch (error) {
      if (providerFailure(error)) throw error;
    }
    if (observed.status === "completed" || observed.status === "succeeded" ||
        ["failed", "cancelled", "canceled", "timeout", "deleted"].includes(observed.status)) return observed;
    await delay(service.pollMs ?? 2300, undefined, { signal });
  } while (Date.now() < until);
  throw new WorkflowWaiting("La generación sigue pendiente. Guardé su referencia para continuar la consulta.");
}

async function waitForTextVideo(raw: string, service: CreativePackageServices, signal: AbortSignal) {
  const jobs = receiptAssets(raw);
  if (jobs.length !== 1) throw new WorkflowWaiting("El servicio no confirmó el envío. Guardé el intento para revisar su estado.");
  let job = jobs[0]!;
  const until = Date.now() + 40_000;
  do {
    signal.throwIfAborted();
    if (job.failed) throw new CreativeMediaUnavailable("video");
    if (job.url) return { id: job.id, url: avatarCdn(job.url) };
    try {
      const reply = await service.send("higgsfield/job_status", { jobId: job.id, sync: true });
      if (!reply.isError) job = receiptAssets(reply.text).find(asset => asset.id === job.id) ?? job;
    } catch (error) {
      if (providerFailure(error)) throw error;
    }
    await delay(service.pollMs ?? 2300, undefined, { signal });
  } while (Date.now() < until);
  throw new WorkflowWaiting("El video sigue pendiente. Guardé su referencia para continuar la consulta.");
}

export async function runMotionPackage(
  input: AgentInput,
  request: CreativeMediaRequest,
  service: CreativePackageServices,
  deliverImage?: (id: string, url: string, order: CreativeModelOrder) => Promise<{ path: string; evidence: string[] }>,
) {
  const { signal, task, dependencies, workflowObjective } = input;
  const { read, action, finish, previous } = mediaCheckpoint(input);
  if (previous) return previous;
  async function deliverVideo(source: VideoSource, target: VideoTarget, index: number) {
    const workflow = input.workflowId;
    if (!workflow || !service.prepareVideo) throw new WorkflowWaiting("Falta el procesamiento local de la entrega.");
    const receipt = verifiedReceipt(await read("package-video-" + index, creativeVideoCheck,
      { jobId: source.jobId, seconds: target.seconds },
      async () => JSON.stringify(await service.prepareVideo!(workflow, task.id, source, target, signal)),
    ), source.jobId, target);
    return finish(verifiedVideoOutcome(workflow, task.id, receipt));
  }
  const issue = validCreativeInputs(request);
  if (issue) throw new WorkflowWaiting(issue);
  const scope = workflowObjective ?? task.objective;
  for (const ref of [request.image, request.video, request.audio]) {
    if (ref && !scope.includes(ref) && !dependencies.some(dep => dep.outcome.artifacts.includes(ref)))
      throw new WorkflowWaiting("Comparte en este chat el enlace autorizado del archivo de referencia.");
  }
  const compatible = creativeModelOrders(request);
  let remaining = request.maxUsd ?? Infinity;
  let overBudget = false;
  for (const [index, order] of compatible.entries()) {
    signal.throwIfAborted();
    const previousAction = task.checkpoint?.calls.find(call => call.id === "package-submit-" + index);
    const quote = quoteSchema.parse(JSON.parse(await read("package-quote-" + index, "motion_cotizar_medio",
      { model: order.model }, async () => {
        try {
          return JSON.stringify(await quoteOrder(order, service));
        } catch (error) {
          signal.throwIfAborted();
          if (providerFailure(error)) throw error;
          return JSON.stringify({ stage: "unavailable" });
        }
      })));
    if (quote.stage !== "quoted" || (!request.quoteOnly && !previousAction && quote.funded === false)) continue;
    if (!previousAction && (quote.usd ?? Infinity) > remaining && Number.isFinite(remaining)) {
      overBudget = true;
      continue;
    }
    if (request.quoteOnly) return finish({
      text: quote.credits !== undefined ? "La cotización es de " + quote.credits + " créditos." :
        quote.usd === null ? "El servicio de locución está disponible y factura según el consumo de la cuenta de voz."
        : "La cotización estimada es de USD " + quote.usd + ".",
      evidence: ["Cotización consultada sin iniciar la generación."], artifacts: [],
    });
    const raw = await action("package-submit-" + index, creativeMediaTool, { index, model: order.model });
    const received = readData(raw);
    if (z.object({ rejected: z.literal(true) }).safeParse(received).success) continue;
    if (order.ref === "higgsfield/generate_video") {
      const result = JSON.parse(await read("package-result-" + index, "motion_consultar_generacion", {},
        async () => JSON.stringify(await waitForTextVideo(raw, service, signal)))) as { id: string; url: string };
      const target = creativeVideoTarget(request, order);
      if (target && service.prepareVideo)
        return deliverVideo({ jobId: result.id, url: result.url, provider: "higgsfield" }, target, index);
      if (service.verifyAsset && !await service.verifyAsset(result.url, signal))
        throw new WorkflowWaiting("El video terminó. Guardé el recibo para volver a comprobar el enlace.");
      return finish({ text: "Terminé el trabajo de animación.", artifacts: [result.url], evidence: ["Recibo de la generación " + result.id + "."] });
    }
    if (order.ref === "elevenlabs-cli/text_to_dialogue") {
      const voice = nativeVoice.safeParse(received).data;
      if (voice) return finish({
        text: "Terminé la locución. El MP3 está guardado en " + voice.file + ".",
        evidence: ["Archivo MP3 confirmado: " + voice.size + " bytes."], artifacts: [voice.file],
      });
    }
    const accepted = prediction(raw, order.model);
    if (!accepted) throw new WorkflowWaiting("El servicio no confirmó el envío. Guardé el intento para revisar su estado.");
    if (quote.usd !== null) remaining -= quote.usd;
    const native = prediction(await read("package-result-" + index, "motion_consultar_generacion", { id: accepted.id },
      async () => JSON.stringify(await waitForPackagePrediction(accepted, order, service, signal)),
    ), order.model);
    if (!native || native.id !== accepted.id) throw new WorkflowWaiting("Guardé la referencia para comprobar el resultado antes de continuar.");
    if (native.status !== "completed" && native.status !== "succeeded") {
      // Only an explicit failure permits another paid attempt. Cancellation and policy rejections stop.
      if (native.status !== "failed" || /policy|content.{0,15}(filter|moderation)|moderation|prohibited/i.test(String(native.error)))
        throw new CreativeMediaUnavailable(request.kind);
      continue;
    }
    const paths = native.outputs?.flatMap(path => {
      try { return [waveCreativeAssetUrl(path)]; } catch { return []; }
    });
    if (!paths?.length) throw new WorkflowWaiting("El trabajo ya terminó. Guardé el recibo para recuperar el archivo.");
    const target = creativeVideoTarget(request, order);
    if (target && service.prepareVideo) {
      if (paths.length !== 1) throw new WorkflowWaiting("Conservé el recibo. No pude identificar un solo video para ajustar.");
      return deliverVideo({ jobId: native.id, url: paths[0]!, provider: "wavespeed" }, target, index);
    }
    if (!deliverImage && service.verifyAsset) await read("package-artifact-" + index, "motion_verificar_medio", { id: native.id },
      async () => {
        const readable = await Promise.all(paths.map(url => service.verifyAsset!(url, signal)));
        signal.throwIfAborted();
        if (readable.some(value => !value))
          throw new WorkflowWaiting("El trabajo terminó. Guardé el recibo para volver a comprobar el enlace.");
        return JSON.stringify({ checked: paths.length });
      });
    const saved = deliverImage && paths.length === 1 ? JSON.parse(await read(
      "package-image", "save_generated_image", { jobId: native.id },
      async () => JSON.stringify(await deliverImage(native.id, paths[0]!, order)),
    )) as Awaited<ReturnType<NonNullable<typeof deliverImage>>> : undefined;
    const files = saved ? [saved.path] : paths;
    const evidence = ["Recibo de la generación " + native.id + ".", ...(saved?.evidence ?? [])];
    return finish({
      text: request.kind === "image" || request.kind === "image_edit"
        ? "Terminé de generar la imagen.\n\n![Imagen generada](" + files[0] + ")"
        : "Terminé el trabajo de " + creativeCategories[request.kind] + ".",
      artifacts: files, evidence,
    });
  }
  if (overBudget) throw new WorkflowWaiting("Las opciones compatibles superan el presupuesto indicado.");
  throw new CreativeMediaUnavailable(request.kind);
}


function verifiedReceipt(raw: string, jobId: string, target: VideoTarget) {
  const receipt = videoDeliveryReceipt.parse(JSON.parse(raw));
  const [w, h] = (target.ratio ?? "").split(":").map(Number);
  // The delivery writer preserves geometry. A saved mismatch can't be reused as proof.
  if (receipt.jobId !== jobId || receipt.seconds !== target.seconds ||
      (target.ratio && (!w || !h || receipt.width * h !== receipt.height * w)))
    throw new WorkflowWaiting("La copia verificada no coincide con el encargo del video.");
  return receipt;
}

function verifiedVideoOutcome(workflow: string, task: string, receipt: VideoDeliveryReceipt): Outcome {
  const url = creativeVideoUrl(workflow, task);
  return {
    text: videoDeliveryText(receipt, url),
    artifacts: [url],
    evidence: [
      "Recibo de la generación " + receipt.jobId + ".",
      "MP4 decodificado y verificado: " + receipt.seconds + " s; " +
        receipt.width + " × " + receipt.height + " píxeles; SHA-256 " + receipt.sha256 + ".",
    ],
  };
}

function savedVideoSource(task: TaskState) {
  if (!task.creativeMedia || !task.checkpoint || task.status !== "completed" ||
      !task.verdict?.accepted || !task.outcome) return;
  const orders = creativeModelOrders(task.creativeMedia);
  const completed = task.checkpoint.calls.filter(call => call.state === "completed" && call.result);
  const candidates = completed.flatMap<{ index: string; source: VideoSource; target: VideoTarget }>(call => {
    const index = /^package-result-(\d+)$/.exec(call.id)?.[1];
    if (!index) return [];
    const order = orders[Number(index)];
    if (!order) return [];
    const target = creativeVideoTarget(task.creativeMedia!, order);
    if (!target) return [];
    const submitted = completed.find(entry => entry.id === "package-submit-" + index &&
      entry.name === creativeMediaTool && entry.args.model === order.model);
    if (!submitted?.result) return [];
    if (order.ref === "wavespeed/run_model") {
      const original = prediction(submitted.result, order.model);
      const video = prediction(call.result!, order.model);
      if (!video || original?.id !== video.id || !["completed", "succeeded"].includes(video.status) ||
          video.outputs?.length !== 1) return [];
      const url = waveCreativeAssetUrl(video.outputs[0]!);
      return [{ index, target, source: { jobId: video.id, url, provider: "wavespeed" as const } }];
    }
    if (order.ref === "higgsfield/generate_video") {
      const result = z.object({ id: predictionId, url: z.url() }).safeParse(decodedToolResult(call.result)).data;
      if (!result || !receiptAssets(submitted.result).some(asset => asset.id === result.id && !asset.failed)) return [];
      return [{ index, target, source: { jobId: result.id, url: avatarCdn(result.url), provider: "higgsfield" as const } }];
    }
    return [];
  });
  return candidates.length === 1 ? candidates[0] : undefined;
}

/** Revises a completed video using its confirmed receipt. This path has no model or provider-write capability. */
export async function reviewSavedMotionVideo(store: WorkflowStore, scope: Scope, workflow: string, signal?: AbortSignal) {
  const lease = randomUUID();
  if (!await store.acquire(scope, workflow, lease))
    throw new WorkflowWaiting("Estoy atendiendo otra revisión de este mismo video.");
  const controller = new AbortController();
  const operation = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const heartbeat = setInterval(() => {
    void store.renew(scope, workflow, lease).then(ok => { if (!ok) controller.abort(); }).catch(() => controller.abort());
  }, 15_000);
  try {
    const run = await store.get(scope, workflow);
    const candidates = run.status === "completed" ? run.tasks.flatMap(task => {
      const saved = savedVideoSource(task);
      return saved ? [{ task, ...saved }] : [];
    }) : [];
    if (candidates.length !== 1)
      throw new WorkflowUnavailable("No encontré un solo video terminado con un recibo válido en este chat.");
    const { task, index, source, target } = candidates[0]!;
    const key = "package-video-" + index;
    const previous = task.checkpoint?.calls.find(call => call.id === key && call.state === "completed");
    if (previous?.result && await Bun.file(creativeVideoPath(scope, workflow, task.id)).exists()) {
      return verifiedVideoOutcome(workflow, task.id, verifiedReceipt(previous.result, source.jobId, target));
    }
    const receipt = await prepareCreativeVideo(scope, workflow, task.id, source, target, operation);
    operation.throwIfAborted();
    const outcome = verifiedVideoOutcome(workflow, task.id, receipt);
    await store.update(scope, workflow, document => {
      const saved = taskIn(document, task.id);
      const checkpoint = saved.checkpoint!;
      const completed = { id: key, name: creativeVideoCheck, state: "completed" as const,
        args: { jobId: source.jobId, seconds: target.seconds }, result: JSON.stringify(receipt) };
      const at = checkpoint.calls.findIndex(call => call.id === key);
      if (at === -1) checkpoint.calls.push(completed);
      else checkpoint.calls[at] = completed;
      checkpoint.final = JSON.stringify(outcome);
      saved.outcome = outcome;
    }, lease);
    return outcome;
  } finally {
    clearInterval(heartbeat);
    await store.release(scope, workflow, lease);
  }
}

