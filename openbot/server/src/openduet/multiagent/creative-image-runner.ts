import { setTimeout as delay } from "node:timers/promises";
import { receiptAssets } from "@openbot/shared/creative-media";
import type { HeadlessTool } from "@openbot/toolkit/headless-tools";
import { McpServerError } from "../../plugins/mcp";
import { callProvider, type Services } from "./avatar-runner";
import { avatarCdn } from "./avatar-video";
import { WorkflowWaiting, type TaskState } from "./contracts";
import {
  creativeImageDigest,
  creativeImageOrder,
  quotedCreativeImage,
} from "./creative-image-order";
import {
  creativeImageAttachmentUrl,
  saveCreativeImage,
} from "./creative-image-storage";
import type { AgentInput } from "./engine";
import { mediaCheckpoint } from "./media-checkpoint";
import {
  decodeParams,
  portraitLimit,
  portraitQuote,
  portraitStatus,
  portraitTool,
  samePortrait,
} from "./portrait-plan";
import type { WorkflowStore } from "./store";

export function pricedCreativeImageTool(
  base: HeadlessTool,
  s: Services,
  task: TaskState,
  workflowId?: string,
): HeadlessTool {
  return {
    ...base,
    execute: async (args) => {
      const entry = task.checkpoint?.calls.find(
        (c) =>
          c.id === "quote" &&
          c.state === "completed" &&
          c.name === portraitTool,
      );
      const order = quotedCreativeImage(entry?.args.params);
      if (
        !order ||
        !samePortrait(
          order,
          decodeParams((args as { params?: unknown })?.params),
        )
      )
        throw Error("La imagen solicitada cambió después de la cotización.");
      const quote = portraitQuote(entry?.result ?? "", order.model);
      return callProvider(
        s,
        "higgsfield/generate_image",
        { params: JSON.stringify({ ...order, ref: quote.ref }) },
        {
          imageWorkflowId: workflowId,
          avatarCharge: {
            kind: "creative-image",
            ...quote,
            digest: creativeImageDigest(order),
          },
        },
      ).catch(error => {
        // A terminal HTTP refusal comes from the connector before a job ID exists.
        if (error instanceof McpServerError && error.status !== undefined && [401, 402, 404, 429].includes(error.status))
          return JSON.stringify({ generationRejected: true });
        throw error;
      });
    },
  };
}

async function waitForImage(job: string, s: Services, signal: AbortSignal, workflowId: string) {
  const deadline = Date.now() + 6 * 60000;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    let raw = "";
    try {
      raw = await callProvider(s, "higgsfield/job_status", {
        jobId: job,
        sync: true,
      }, { imageWorkflowId: workflowId });
    } catch (error) {
      if (!/401|429|5\d\d|network|fetch|timeout|ECONN/i.test(String(error)))
        throw error;
    }
    const receipt = receiptAssets(raw).find((asset) => asset.id === job);
    if (receipt?.failed)
      throw Error("El servicio marcó la generación de la imagen como fallida.");
    if (receipt?.url) return avatarCdn(receipt.url);
    await delay(3500, undefined, { signal });
  }
  throw new WorkflowWaiting(
    "La imagen sigue en preparación. Guardé la referencia para continuar la consulta.",
  );
}

export class CreativeImageQuoteUnavailable extends Error {}

export async function runCreativeImage(
  input: AgentInput,
  s: Services,
  store: Pick<WorkflowStore, "get">,
) {
  const { workflowId, task, signal } = input;
  if (
    !workflowId ||
    task.id !== "creative_image" ||
    task.role !== "artista" ||
    task.dependsOn.length
  )
    throw Error("No encontré la tarea del Artista para esta imagen.");
  const { read, action, finish, previous } = mediaCheckpoint(input);
  if (previous) return previous;
  const workflow = await store.get(s.scope, workflowId);
  const portrait = workflow.tasks.some(
    (t) =>
      t.id === "avatar" &&
      t.role === "animador" &&
      t.dependsOn.includes(task.id),
  );
  const savedQuote = task.checkpoint?.calls.find(c => c.id === "quote");
  const order = savedQuote ? quotedCreativeImage(savedQuote.args.params) : creativeImageOrder(
    task.objective,
    portrait,
    workflow.tasks.length === 1 ? process.env.OPENDUET_IMAGE_FAST_MODEL : "",
  );
  if (!order) throw Error("No pude recuperar los parámetros de la cotización de esta imagen.");
  const quoteArgs = { params: JSON.stringify({ ...order, get_cost: true }) };
  const quote = await (async () => {
    try {
      return portraitQuote(
        await read("quote", portraitTool, quoteArgs, () =>
          callProvider(s, "higgsfield/generate_image", quoteArgs, {
            avatarQuote: true,
            imageWorkflowId: workflowId,
          }),
        ),
        order.model,
      );
    } catch (error) {
      signal.throwIfAborted();
      if (workflow.tasks.length === 1 && !task.checkpoint?.calls.some(call => call.id === "submit"))
        throw new CreativeImageQuoteUnavailable("No pude confirmar la disponibilidad para cotizar la imagen.", { cause: error });
      throw error;
    }
  })();
  const limit = portraitLimit(workflow.objective);
  if (limit !== undefined && quote.credits > limit)
    throw Error(
      "La cotización de " +
        quote.credits +
        " créditos supera el presupuesto indicado de " +
        limit +
        ".",
    );
  const submitted = await action("submit", portraitTool, {
    params: JSON.stringify(order),
  });
  if (workflow.tasks.length === 1 && submitted === JSON.stringify({ generationRejected: true }))
    throw new CreativeImageQuoteUnavailable("El primer servicio rechazó la generación antes de crear un trabajo.");
  const jobs = receiptAssets(submitted);
  const job = jobs.length === 1 && !jobs[0]?.failed ? jobs[0]?.id : undefined;
  if (!job)
    throw new WorkflowWaiting(
      "El servicio aún no confirmó una generación identificable. Conservé el envío.",
    );
  const result = await read(
    "result",
    portraitStatus,
    { jobId: job, ...(jobs[0]?.url ? { source: "submission" } : {}) },
    async () =>
      JSON.stringify({
        job_id: job,
        status: "completed",
        result_url: jobs[0]?.url ? avatarCdn(jobs[0].url) : await waitForImage(job, s, signal, workflowId),
      }),
  );
  const url = receiptAssets(result).find(
    (asset) => asset.id === job && !asset.failed,
  )?.url;
  if (!url) throw Error("La imagen recibida no corresponde a este trabajo.");
  const saved = JSON.parse(
    await read("attachment", "save_generated_image", { jobId: job }, async () =>
      JSON.stringify(
        await saveCreativeImage(
          s.database,
          s.scope,
          workflowId,
          job,
          url,
          portrait,
          signal,
        ),
      ),
    ),
  ) as Awaited<ReturnType<typeof saveCreativeImage>>;
  const artifact = creativeImageAttachmentUrl(saved.attachmentId);
  return finish({
    text: "Terminé de generar la imagen. [Ver imagen](" + artifact + ")",
    artifacts: [artifact],
    evidence: [
      "Una generación de imagen: " + job,
      "Archivo PNG decodificado: " +
        saved.width +
        " × " +
        saved.height +
        " píxeles.",
      "SHA-256: " + saved.sha256,
    ],
  });
}
