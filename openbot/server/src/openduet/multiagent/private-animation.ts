import { z } from "zod";
import { PERSON_INITIATOR } from "../../audit";
import type { Database } from "../../db/client";
import {
  mediaInTurn,
  privateConfirm,
  privateUpload,
  type PrivateMediaKind,
} from "../../plugins/private-animation-image";
import { toolNameFor, type PluginStore } from "../../plugins/store";
import { vendorAnswer } from "../../plugins/tools";
import { connectorForSpecialist } from "./runners";
import type { TaskState } from "./contracts";
import { creativeImageAttachmentId } from "./creative-image-storage";
import { isAvatarTask } from "./avatar-plan";
import { isCreativeVideoTask } from "./creative-image-plan";
import type { Scope } from "./store";

export async function creativePrivateTools(
  database: Database,
  store: PluginStore,
  scope: Scope,
  nested: boolean,
  task?: TaskState,
  workflowId?: string,
) {
  const fromArtist = task?.dependsOn.includes("creative_image") && (isAvatarTask(task) || isCreativeVideoTask(task));
  const kinds: readonly PrivateMediaKind[] =
    task?.role === "animador" && !isAvatarTask(task) && !isCreativeVideoTask(task) ? ["image", "video", "audio"]
    : task?.role === "auditor" || task?.role === "tecnico_render" ? ["video"]
    : ["image"];
  const grants = await store.listForAgent(scope.botId);
  if (
    ![privateUpload, privateConfirm].every((ref) =>
      grants.tools.some((t) => t.ref === ref),
    )
  )
    return [];
  // During delegation the artist has not produced its PNG yet. The tool can be advertised
  // on the existing grant, but only a persisted handoff from this workflow can supply bytes.
  const generatedId = fromArtist && workflowId ? creativeImageAttachmentId(scope, workflowId) : undefined;
  const reference = task?.checkpoint?.calls.find(call => call.id === "image" && call.name === "avatar_reference" && call.state === "completed");
  const images = fromArtist
    ? generatedId && reference?.result && JSON.parse(reference.result).attachmentId === generatedId
      ? [{id: generatedId, name: "Referencia de este trabajo", mime: "image/png"}] : []
    : await mediaInTurn(database, {actorId: scope.ownerId, threadId: scope.threadId}, kinds);
  if (!images.length && !(fromArtist && nested)) return [];
  return [privateUpload, privateConfirm].map((ref) =>
    connectorForSpecialist(
      {
        ref,
        name: toolNameFor(ref),
        initiator: PERSON_INITIATOR,
        description:
          (ref === privateUpload
            ? "Sube de forma privada un archivo de referencia enviado en este chat."
            : "Confirma la subida privada previa y devuelve el identificador de la referencia.") +
          (fromArtist
            ? " Usa exclusivamente la referencia confirmada que entrega el Artista en este trabajo."
            : " Usa el mismo attachmentId en ambos pasos. Archivos enviados: " + JSON.stringify(images)),
        parameters: z.object({ attachmentId: z.string().uuid().optional() }),
        execute: async (args: unknown) => {
          const id =
            (args as { attachmentId?: string })?.attachmentId ??
            (images.length === 1 ? images[0]?.id : undefined);
          if (!id || !images.some((img) => img.id === id))
            throw new Error(kinds.length === 1 && kinds[0] === "image"
              ? "Elige una imagen enviada en este trabajo."
              : "Elige un archivo multimedia enviado en este trabajo.");
          const result = await store.callTool({
            ref,
            args: {},
            botId: scope.botId,
            actorId: scope.ownerId,
            initiator: PERSON_INITIATOR,
            animatorImage: { threadId: scope.threadId, attachmentId: id, kinds },
          });
          return vendorAnswer(result);
        },
      },
      nested,
      false,
    ),
  );
}
