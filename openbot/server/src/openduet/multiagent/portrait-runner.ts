import { setTimeout as delay } from "node:timers/promises";
import type { HeadlessTool } from "@openbot/toolkit/headless-tools";
import { receiptAssets } from "@openbot/shared/creative-media";
import {
  imagesInTurn,
  privateConfirm,
  sentImage,
  uploadedImageId,
} from "../../plugins/private-animation-image";
import { callProvider, type Services } from "./avatar-runner";
import { mediaCheckpoint } from "./media-checkpoint";
import type { AgentInput } from "./engine";
import { specialistModel, type TaskState, WorkflowWaiting } from "./contracts";
import type { WorkflowStore } from "./store";
import type { ModelCall } from "./models";
import {
  confirm,
  decodeParams,
  portraitDigest,
  portraitLimit,
  portraitModel,
  portraitParams,
  portraitQuote,
  portraitStage,
  portraitStatus,
  portraitTool,
  quotedPortrait,
  samePortrait,
} from "./portrait-plan";
import { auditPortrait, portraitSource, referenceId } from "./portrait-audit";

export function pricedPortraitTool(
  base: HeadlessTool,
  s: Services,
  task: TaskState,
): HeadlessTool {
  return {
    ...base,
    execute: async (args) => {
      const entry = task.checkpoint?.calls.find(
        (c) =>
          c.id === "quote" &&
          c.name === portraitTool &&
          c.state === "completed",
      );
      const params = quotedPortrait(entry?.args.params);
      const quote = portraitQuote(entry?.result ?? "");
      if (
        !samePortrait(
          params,
          decodeParams((args as { params?: unknown })?.params),
        )
      )
        throw Error("La solicitud cambió después de cotizar.");
      return callProvider(
        s,
        "higgsfield/generate_image",
        { params: JSON.stringify({ ...params, ref: quote.ref }) },
        {
          avatarCharge: {
            kind: "portrait",
            ...quote,
            digest: portraitDigest(params),
          },
        },
      );
    },
  };
}
export async function runPortrait(
  input: AgentInput,
  s: Services,
  store: Pick<WorkflowStore, "get">,
  model: ModelCall,
) {
  const { workflowId, task, signal } = input;
  if (!workflowId) throw Error("Falta el trabajo del avatar.");
  const { read, action, finish, previous } = mediaCheckpoint(input);
  if (previous) return previous;
  const scope = { actorId: s.scope.ownerId, threadId: s.scope.threadId };
  const confirmed = (id: string) =>
    uploadedImageId(
      s.database,
      s.scope.ownerId,
      s.scope.botId,
      s.scope.threadId,
      id,
      privateConfirm,
    );
  const stage = portraitStage(task);
  if (stage === "reference") {
    const id = await read("attachment", "portrait_attachment", {}, async () => {
      const files = await imagesInTurn(s.database, scope);
      if (files.length !== 1)
        throw Error(
          "Adjunta un único PNG del avatar a este trabajo para usarlo como referencia.",
        );
      const file = files[0]!;
      if ((await sentImage(s.database, scope, file.id)).mime !== "image/png")
        throw Error("La referencia debe ser el PNG del avatar.");
      return file.id;
    });
    if (!(await confirmed(id))) {
      if (
        !(await uploadedImageId(
          s.database,
          s.scope.ownerId,
          s.scope.botId,
          s.scope.threadId,
          id,
        ))
      )
        await action("upload", "mcp__higgsfield__media_upload", {
          attachmentId: id,
        });
      await action("confirm", confirm, { attachmentId: id });
    }
    const media = await read(
      "confirmed",
      "avatar_reference",
      { attachmentId: id },
      async () => {
        const value = await confirmed(id);
        if (!value)
          throw Error(
            "La imagen aún no tiene una referencia privada confirmada.",
          );
        return value;
      },
    );
    return finish({
      text: "Confirmé la referencia privada del avatar.",
      evidence: [
        "Adjunto confirmado: " + id,
        "Referencia confirmada: " + media,
      ],
      artifacts: [],
    });
  }
  const run = await store.get(s.scope, workflowId);
  const generation =
    stage === "generate"
      ? task
      : run.tasks.find(
          (t) =>
            task.dependsOn.includes(t.id) &&
            t.role === "artista" &&
            t.status === "completed",
        );
  if (!generation) throw Error("No encontré el trabajo terminado del Artista.");
  const attachment = referenceId(run, generation);
  const media = await confirmed(attachment);
  if (!media)
    throw Error(
      "El PNG de este trabajo requiere confirmación privada antes de cotizar o verificar.",
    );
  if (stage === "generate") {
    const params = portraitParams.parse({
      model: portraitModel,
      prompt:
        "Preserve the identity and artistic style of the attached avatar. Full-body vertical portrait from head to toe, both hands and both feet visible. Follow the user's artistic direction: " +
        task.objective,
      medias: [{ role: "image_references", value: media }],
      size: "2160x3840",
      aspect_ratio: "9:16",
      resolution: "4k",
      count: 1,
      output_format: "png",
    });
    const quoteArgs = { params: JSON.stringify({ ...params, get_cost: true }) };
    const quote = portraitQuote(
      await read("quote", portraitTool, quoteArgs, () =>
        callProvider(s, "higgsfield/generate_image", quoteArgs, {
          avatarQuote: true,
        }),
      ),
    );
    const limit = portraitLimit(run.objective);
    if (limit !== undefined && quote.credits > limit)
      throw Error(
        "La imagen cuesta " +
          quote.credits +
          " créditos y el límite es " +
          limit +
          ". Detuve la generación antes del envío.",
      );
    const result = await action("submit", portraitTool, {
      params: JSON.stringify(params),
    });
    const assets = receiptAssets(result);
    const job = assets.length === 1 ? assets[0]?.id : undefined;
    if (!job)
      throw new WorkflowWaiting(
        "El envío aún no tiene un recibo único. Conservo la operación para evitar otro cargo.",
      );
    const status = await read(
      "result",
      portraitStatus,
      { jobId: job },
      async () => {
        const until = Date.now() + 300000;
        while (Date.now() < until) {
          signal.throwIfAborted();
          const raw = await callProvider(s, "higgsfield/job_status", {
            jobId: job,
            sync: true,
          });
          const asset = receiptAssets(raw).find((a) => a.id === job);
          if (asset?.failed)
            throw Error("El servicio marcó la imagen como fallida.");
          if (asset?.url)
            return JSON.stringify({
              job_id: job,
              status: "completed",
              result_url: asset.url,
            });
          await delay(3000, undefined, { signal });
        }
        throw Error(
          "La imagen sigue en preparación. Conservo el identificador para reanudar la consulta.",
        );
      },
    );
    const url = receiptAssets(status)[0]?.url;
    if (!url) throw Error("Falta el enlace de la imagen.");
    return finish({
      text: "Generé una imagen a partir de tu referencia privada.",
      artifacts: [url],
      evidence: [
        "Una generación: " + job,
        "Cotización con referencia confirmada: " + quote.credits + " créditos.",
      ],
    });
  }
  if (stage !== "audit")
    throw Error("La tarea no corresponde a una revisión de retrato.");
  const proof = portraitSource(run, task, media);
  const cfg = specialistModel(task);
  const checked = JSON.parse(
    await read(
      "portrait_inspection",
      "portrait_visual_inspection",
      { jobId: proof.job },
      async () => {
        const image = await sentImage(s.database, scope, attachment);
        return JSON.stringify(
          await auditPortrait({
            url: proof.url,
            reference: Buffer.from(image.bytes),
            model: cfg.model,
            effort: cfg.effort,
            call: model,
            signal,
          }),
        );
      },
    ),
  ) as Awaited<ReturnType<typeof auditPortrait>>;
  return finish({
    text:
      "Verifiqué el PNG de 2160 × 3840 píxeles. " +
      checked.observation +
      " [Abrir imagen](" +
      proof.url +
      ")",
    artifacts: [proof.url],
    evidence: [
      "Comparación independiente con el adjunto original: " +
        checked.observation,
      "Archivo PNG decodificado, 2160 × 3840 píxeles. SHA-256: " +
        checked.sha256,
      "Una generación comprobada: " + proof.job,
    ],
  });
}
