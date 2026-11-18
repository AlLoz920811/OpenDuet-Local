import { z } from "zod";

const messageSchema = z.object({
  subject: z.string().nullish(),
  from: z
    .object({
      emailAddress: z
        .object({
          name: z.string().nullish(),
          address: z.string().nullish(),
        })
        .nullish(),
    })
    .nullish(),
  receivedDateTime: z.string().nullish(),
  isRead: z.boolean().nullish(),
  bodyPreview: z.string().nullish(),
  webLink: z.string().nullish(),
});

export type MemoryMail = z.infer<typeof messageSchema> & { offset: number };

const envelope =
  /^CRITICAL: The following [^\r\n]*\r?\n<untrusted_data source="[^"\r\n]*">\r?\n/;
const messagesStart = /^\{\s*"messages"\s*:\s*\[/;

/** Imported connector output can end mid-message. Only display complete JSON objects. */
export function extractMemoryMail(
  content: string,
): { messages: MemoryMail[]; partial: boolean } | null {
  const payload = content.trimStart().replace(envelope, "").trimStart();
  const start = messagesStart.exec(payload);
  if (!start) return null;

  const messages: MemoryMail[] = [];
  let offset = start[0].length;
  while (offset < payload.length) {
    while (/\s/.test(payload[offset] ?? "")) offset++;
    if (payload[offset] === "]") return { messages, partial: false };
    if (payload[offset] !== "{") break;
    const end = objectEnd(payload, offset);
    if (end === null) break;

    try {
      const record = messageSchema.safeParse(
        JSON.parse(payload.slice(offset, end)),
      );
      if (
        !record.success ||
        (record.data.subject == null &&
          record.data.from == null &&
          record.data.receivedDateTime == null &&
          record.data.isRead == null)
      ) {
        return null;
      }
      messages.push({ ...record.data, offset });
    } catch {
      break;
    }

    offset = end;
    while (/\s/.test(payload[offset] ?? "")) offset++;
    if (payload[offset] === "]") return { messages, partial: false };
    if (payload[offset] !== ",") break;
    offset++;
  }
  return { messages, partial: true };
}

function objectEnd(text: string, start: number): number | null {
  let depth = 0;
  let quoted = false;
  for (let i = start; i < text.length; i++) {
    const character = text[i];
    if (quoted) {
      if (character === "\\") i++;
      else if (character === '"') quoted = false;
    } else if (character === '"') {
      quoted = true;
    } else if (character === "{") {
      depth++;
    } else if (character === "}") {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return null;
}

export function memoryWebLink(value: string | null | undefined) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.href
      : null;
  } catch {
    return null;
  }
}
