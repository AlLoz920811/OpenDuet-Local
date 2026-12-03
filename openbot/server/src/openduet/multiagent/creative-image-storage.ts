import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq, isNull } from "drizzle-orm";
import { MAX_IMAGE_BYTES } from "@openbot/shared/attachments";
import type { Database } from "../../db/client";
import {
  attachments,
  channelMemberships,
  channels,
  intelligenceChannelMappings,
} from "../../db/schema";
import { sniffMimeType } from "../../channels/attachment-mime";
import { media } from "../../plugins/blender-export";
import { downloadAvatarMedia } from "./avatar-video";
import { checkPortraitDimensions } from "./portrait-audit";
import type { Scope } from "./store";

export function creativeImageAttachmentId(scope: Scope, workflowId: string) {
  const digest = createHash("sha256")
    .update(
      JSON.stringify([
        "creative_image",
        scope.ownerId,
        scope.botId,
        scope.threadId,
        workflowId,
      ]),
    )
    .digest();
  digest[6] = (digest[6]! & 15) | 0x80;
  digest[8] = (digest[8]! & 63) | 0x80;
  const h = digest.toString("hex");
  return [
    h.slice(0, 8),
    h.slice(8, 12),
    h.slice(12, 16),
    h.slice(16, 20),
    h.slice(20, 32),
  ].join("-");
}
export const creativeImageAttachmentUrl = (id: string) =>
  "/api/attachments/" + id;

export async function samePngPixels(first: Buffer, second: Buffer, signal: AbortSignal) {
  const ffmpeg = process.env.OPENDUET_BLENDER_FFMPEG;
  if (!ffmpeg || first.length < 33 || second.length < 33 ||
      !first.subarray(0, 24).equals(second.subarray(0, 24))) return false;
  const dir = await mkdtemp(join(tmpdir(), "openduet-artista-"));
  try {
    const digest = async (bytes: Buffer, name: string) => {
      const file = join(dir, name);
      await writeFile(file, bytes, { signal });
      const { out } = await media(ffmpeg, [
        "-v", "error", "-xerror", "-i", file, "-frames:v", "1", "-pix_fmt", "rgba",
        "-f", "hash", "-hash", "sha256", "-",
      ], 45000);
      return /^SHA256=([a-f0-9]{64})$/im.exec(out.toString())?.[1];
    };
    const [a, b] = await Promise.all([digest(first, "saved.png"), digest(second, "received.png")]);
    return !!a && a === b;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function readPng(url: string, portrait: boolean, signal: AbortSignal, vendor?: "higgsfield" | "wavespeed") {
  const ffmpeg = process.env.OPENDUET_BLENDER_FFMPEG;
  if (!ffmpeg) throw Error("Falta el decodificador de imágenes.");
  const dir = await mkdtemp(join(tmpdir(), "openduet-artista-"));
  try {
    const source = join(dir, "source");
    await downloadAvatarMedia(url, source, signal, vendor);
    let bytes = await readFile(source);
    const isPng = sniffMimeType(bytes, "image/png") === "image/png";
    if (!isPng || bytes.length > MAX_IMAGE_BYTES) {
      const png = join(dir, "reference.png");
      // Compression is lossless at every level. Reserve the expensive pass for the attachment size limit.
      for (const level of isPng ? ["9"] : ["1", "9"]) {
        signal.throwIfAborted();
        await media(ffmpeg, [
          "-y", "-v", "error", "-xerror", "-i", source, "-frames:v", "1", "-c:v", "png",
          "-compression_level", level, "-pred", "mixed", png,
        ], 60000);
        bytes = await readFile(png);
        if (bytes.length <= MAX_IMAGE_BYTES) break;
      }
    } else {
      // A matching header alone does not establish that the file can be displayed.
      await media(
        ffmpeg,
        [
          "-v",
          "error",
          "-xerror",
          "-i",
          source,
          "-frames:v",
          "1",
          "-f",
          "null",
          "-",
        ],
        45000,
      );
    }
    if (
      sniffMimeType(bytes, "image/png") !== "image/png" ||
      bytes.length < 33 ||
      bytes.length > MAX_IMAGE_BYTES
    )
      throw Error(
        "La imagen generada supera el tamaño admitido para entregarla en el chat.",
      );
    if (portrait) checkPortraitDimensions(bytes);
    return bytes;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function saveCreativeImage(
  db: Database,
  scope: Scope,
  workflow: string,
  job: string,
  url: string,
  portrait: boolean,
  signal: AbortSignal,
  vendor?: "higgsfield" | "wavespeed",
) {
  const id = creativeImageAttachmentId(scope, workflow);
  const group = "creative-image:" + workflow + ":" + job;
  const bytes = await readPng(url, portrait, signal, vendor);
  const width = bytes.readUInt32BE(16),
    height = bytes.readUInt32BE(20);
  const stored = await db.transaction(async (tx) => {
    const [channel] = await tx
      .select({ id: channels.id })
      .from(channels)
      .innerJoin(
        intelligenceChannelMappings,
        eq(intelligenceChannelMappings.channelId, channels.id),
      )
      .innerJoin(
        channelMemberships,
        eq(channelMemberships.channelId, channels.id),
      )
      .where(
        and(
          eq(intelligenceChannelMappings.userId, scope.ownerId),
          eq(intelligenceChannelMappings.threadId, scope.threadId),
          eq(channelMemberships.userId, scope.ownerId),
          isNull(channels.deletedAt),
        ),
      )
      .limit(1);
    if (!channel)
      throw Error("El chat de destino de esta imagen ya no está disponible.");
    const inserted = await tx
      .insert(attachments)
      .values({
        id,
        channelId: channel.id,
        uploadedBy: scope.ownerId,
        name: "Imagen-" + workflow.slice(0, 8) + ".png",
        mimeType: "image/png",
        sizeBytes: bytes.length,
        bytes,
        attachedAt: new Date(),
        uploadGroup: group,
      })
      .onConflictDoNothing({ target: attachments.id })
      .returning({ id: attachments.id });
    if (!inserted.length) {
      const [saved] = await tx
        .select({ bytes: attachments.bytes })
        .from(attachments)
        .where(
          and(
            eq(attachments.id, id),
            eq(attachments.uploadedBy, scope.ownerId),
            eq(attachments.channelId, channel.id),
            eq(attachments.uploadGroup, group),
          ),
        );
      if (!saved)
        throw Error(
          "El archivo guardado no coincide con la generación recibida.",
        );
      return Buffer.from(saved.bytes);
    }
  });
  // A replay may use a different lossless encoder version. Return the digest of the bytes actually served.
  if (stored && !stored.equals(bytes) && !(await samePngPixels(stored, bytes, signal)))
    throw Error("El archivo guardado no coincide con la generación recibida.");
  return {
    attachmentId: id,
    width,
    height,
    sha256: createHash("sha256").update(stored ?? bytes).digest("hex"),
  };
}
