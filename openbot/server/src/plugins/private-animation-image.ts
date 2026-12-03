import { MAX_IMAGE_BYTES } from "@openbot/shared/attachments";
import { and, eq, inArray, isNotNull, isNull, notLike, or, sql } from "drizzle-orm";
import { sniffMimeType } from "../channels/attachment-mime";
import type { Database } from "../db/client";
import {
  attachments,
  auditEvents,
  channels,
  intelligenceChannelMappings,
  channelMemberships,
} from "../db/schema";
import { McpServerError } from "./mcp";

export const privateUpload = "higgsfield/media_upload";
export const privateConfirm = "higgsfield/media_confirm";
export const isPrivateAnimationRef = (ref: string) =>
  ref === privateUpload || ref === privateConfirm;
export type ImageScope = { actorId: string; threadId: string };
export type PrivateMediaKind = "image" | "video" | "audio";
const extensions: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "video/mp4": "mp4",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
};

function scopeFilter(scope: ImageScope, kinds: readonly PrivateMediaKind[]) {
  return and(
    eq(intelligenceChannelMappings.threadId, scope.threadId),
    eq(intelligenceChannelMappings.userId, scope.actorId),
    eq(channelMemberships.userId, scope.actorId),
    isNull(channels.deletedAt),
    isNotNull(attachments.attachedAt),
    inArray(attachments.mimeType, Object.keys(extensions).filter((mime) =>
      kinds.some((kind) => mime.startsWith(kind + "/")))),
  );
}
export async function mediaInTurn(db: Database, scope: ImageScope, kinds: readonly PrivateMediaKind[]) {
  return db
    .select({ id: attachments.id, name: attachments.name, mime: attachments.mimeType })
    .from(attachments)
    .innerJoin(channels, eq(channels.id, attachments.channelId))
    .innerJoin(
      intelligenceChannelMappings,
      eq(intelligenceChannelMappings.channelId, channels.id),
    )
    .innerJoin(
      channelMemberships,
      eq(channelMemberships.channelId, channels.id),
    )
    .where(and(scopeFilter(scope, kinds),or(isNull(attachments.uploadGroup),notLike(attachments.uploadGroup,"creative-image:%"))))
    .limit(100);
}
export async function imagesInTurn(db: Database, scope: ImageScope) {
  return (await mediaInTurn(db, scope, ["image"])).map(({ id, name }) => ({ id, name }));
}
export async function sentMedia(db: Database, scope: ImageScope, id: string, kinds: readonly PrivateMediaKind[]) {
  const [image] = await db
    .select({ bytes: attachments.bytes, mime: attachments.mimeType })
    .from(attachments)
    .innerJoin(channels, eq(channels.id, attachments.channelId))
    .innerJoin(
      intelligenceChannelMappings,
      eq(intelligenceChannelMappings.channelId, channels.id),
    )
    .innerJoin(
      channelMemberships,
      eq(channelMemberships.channelId, channels.id),
    )
    .where(and(scopeFilter(scope, kinds), eq(attachments.id, id)))
    .limit(1);
  if (
    !image ||
    image.bytes.length > MAX_IMAGE_BYTES ||
    sniffMimeType(image.bytes, image.mime) !== image.mime
  )
    throw new Error(kinds.length === 1 && kinds[0] === "image"
      ? "No encontré una imagen enviada y válida en este trabajo."
      : "No encontré un adjunto multimedia válido y enviado en este trabajo.");
  return { ...image, filename: id + "." + extensions[image.mime] };
}
export async function sentImage(db: Database, scope: ImageScope, id: string) {
  return sentMedia(db, scope, id, ["image"]);
}
export async function uploadedImageId(
  db: Database,
  actor: string,
  bot: string,
  thread: string,
  attachmentId: string,
  operation: typeof privateUpload | typeof privateConfirm = privateUpload,
) {
  const [row] = await db
    .select({ media: sql<string>`${auditEvents.payload}->>'privateMediaId'` })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.eventType, "mcp.call_succeeded"),
        eq(auditEvents.targetId, operation),
        sql`${auditEvents.payload}->>'actor' = ${actor}`,
        sql`${auditEvents.payload}->>'bot' = ${bot}`,
        sql`${auditEvents.payload}->>'privateThread' = ${thread}`,
        sql`${auditEvents.payload}->>'privateAttachment' = ${attachmentId}`,
      ),
    )
    .orderBy(sql`${auditEvents.createdAt} desc`)
    .limit(1);
  return row?.media;
}
export async function retryMediaRead<T>(
  allowed: boolean,
  call: () => Promise<T>,
): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (!allowed || !(error instanceof McpServerError) || error.status !== 401)
      throw error;
    return call();
  }
}
function findSlot(value: unknown): { id: string; url: URL } | undefined {
  if (!value || typeof value !== "object") return;
  const item = value as Record<string, unknown>;
  if (
    typeof item.media_id === "string" &&
    typeof item.upload_url === "string"
  ) {
    const url = new URL(item.upload_url);
    const storage =
      /(?:^|\.)(?:higgsfield\.(?:ai|app)|amazonaws\.com|r2\.cloudflarestorage\.com|storage\.googleapis\.com)$/i.test(
        url.hostname,
      );
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      !storage ||
      !/^[\w-]{1,160}$/.test(item.media_id)
    )
      throw new Error(
        "El servicio no devolvió un destino de almacenamiento privado admitido (" +
          url.hostname.slice(0, 140) +
          ").",
      );
    return { id: item.media_id, url };
  }
  for (const child of Object.values(item)) {
    const slot = findSlot(child);
    if (slot) return slot;
  }
}
function signedUploadFromText(text: string) {
  // Some MCP clients receive Markdown and a sample curl command. Extract data only.
  const urls = [...text.matchAll(/https:\/\/[^\s'"<>`\\)]+/gi)].map((m) =>
    m[0]!.replace(/(?:&amp;)/g, "&"),
  );
  const unique = [...new Set(urls)].filter((raw) => {
    try {
      const url = new URL(raw);
      return [...url.searchParams.keys()].some((k) =>
        /signature|^sig$/i.test(k),
      );
    } catch {
      return false;
    }
  });
  const ids = [
    ...text.matchAll(
      /(?:media[_\s-]*id|upload[_\s-]*id|file[_\s-]*id)\b["'*`\s:=>-]{1,22}([a-z\d][\w-]{7,159})/gi,
    ),
  ].map((m) => m[1]!);
  const uniqueIds = [...new Set(ids.filter((id) => /\d/.test(id)))];
  if (unique.length === 1 && uniqueIds.length === 1)
    return { upload_url: unique[0], media_id: uniqueIds[0] };
  const filenames = [
    ...text.matchAll(/[\w-]{8}-[\w-]{27,36}\.(?:png|jpe?g|webp|mp4|mp3|wav)/gi),
  ].map((m) => m[0]!.split(".")[0]);
  const uuids = [
    ...new Set(
      (
        text
          .replace(/https?:\/\/\S+/gi, " ")
          .match(/[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}/gi) ?? []
      ).filter((id) => !filenames.includes(id)),
    ),
  ];
  if (unique.length === 1 && uuids.length === 1)
    return { upload_url: unique[0], media_id: uuids[0] };
  throw new Error(
    "Respuesta de carga no reconocida. Destinos firmados: " +
      unique.length +
      ", identificadores: " +
      uniqueIds.length +
      ", referencias UUID: " +
      uuids.length +
      ".",
  );
}
export async function putPrivateImage(
  text: string,
  bytes: Uint8Array,
  mime: string,
  send: typeof fetch = fetch,
) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = signedUploadFromText(text);
  }
  const slot = findSlot(parsed);
  if (!slot)
    throw new Error(
      "El servicio no devolvió el identificador y el destino para la carga privada.",
    );
  const response = await send(slot.url, {
    method: "PUT",
    redirect: "error",
    credentials: "omit",
    headers: { "content-type": mime },
    body: new Uint8Array(bytes),
    signal: AbortSignal.timeout(45000),
  }).catch(() => {
    throw new Error(
      "No se pudo transmitir el adjunto al almacenamiento privado.",
    );
  });
  if (!response.ok)
    throw new Error("La carga privada devolvió HTTP " + response.status);
  return slot.id;
}
