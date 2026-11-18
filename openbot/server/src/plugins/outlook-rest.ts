import type { OutlookMessageBody } from "@openbot/shared/outlook-table";
import { z } from "zod";
import {
  markUntrusted,
  UNTRUSTED_TAG,
  untrustedNotice,
} from "../untrusted-content";
import type { McpCallResult, McpTool } from "./mcp";

const GRAPH_ROOT = "https://graph.microsoft.com/v1.0";
const MESSAGE_FIELDS =
  "id,subject,from,receivedDateTime,isRead,webLink,bodyPreview";
const BODY_LIMIT = 20_000;
const VIEWER_BODY_LIMIT = 1_000_000;
const MAX_RESULTS = 25;

const listInput = z.strictObject({
  maxResults: z.number().int().min(1).max(MAX_RESULTS).optional(),
  unreadOnly: z.boolean().optional(),
  receivedAfter: z.iso.datetime({ offset: true }).optional(),
});

const readInput = z.strictObject({
  messageId: z
    .string()
    .min(1)
    .max(512)
    .regex(/^[\w+/=-]+$/),
});

export const OUTLOOK_LIST_MESSAGES = "outlook_list_messages";
export const OUTLOOK_READ_MESSAGE = "outlook_read_message";
export function isOutlookInboxTool(ref: string | null | undefined) {
  return (
    ref === `microsoft-outlook/${OUTLOOK_LIST_MESSAGES}` ||
    ref === `microsoft-outlook-personal/${OUTLOOK_LIST_MESSAGES}`
  );
}
export const outlookReadTools = [
  OUTLOOK_LIST_MESSAGES,
  OUTLOOK_READ_MESSAGE,
] as const;
export const listNeedsCredential = false;

export async function listTools(): Promise<McpTool[]> {
  return [
    {
      name: OUTLOOK_LIST_MESSAGES,
      description:
        "Lista los correos recientes de la bandeja de entrada de Outlook, del más nuevo al más antiguo. receivedAfter recibe una fecha ISO 8601 para limitar la búsqueda. Usa el id de un correo para leerlo completo.",
      inputSchema: z.toJSONSchema(listInput),
    },
    {
      name: OUTLOOK_READ_MESSAGE,
      description:
        "Lee un correo del buzón de Outlook por su id. Devuelve el contenido en texto cuando está disponible. Es una operación de solo lectura.",
      inputSchema: z.toJSONSchema(readInput),
    },
  ];
}

const messageSchema = z.object({
  id: z.string(),
  subject: z.string().nullish(),
  from: z
    .object({
      emailAddress: z
        .object({ name: z.string(), address: z.string() })
        .nullish(),
    })
    .nullish(),
  receivedDateTime: z.string().nullish(),
  isRead: z.boolean().nullish(),
  webLink: z.string().nullish(),
  bodyPreview: z.string().nullish(),
  body: z.object({ contentType: z.string(), content: z.string() }).nullish(),
});
const inboxSchema = z.object({ value: z.array(messageSchema) });
const inboxResultSchema = z.object({
  messages: inboxSchema.shape.value.max(MAX_RESULTS),
});

const ARCHIVE_PAGE_SIZE = 250;
const archiveMessageSchema = messageSchema.omit({ body: true }).extend({
  // A full mailbox includes drafts and older items without a complete sender.
  from: z
    .object({
      emailAddress: z
        .object({ name: z.string().nullish(), address: z.string().nullish() })
        .nullish(),
    })
    .nullish(),
});
const archivePageSchema = z.object({
  value: z.array(archiveMessageSchema).max(ARCHIVE_PAGE_SIZE),
  "@odata.nextLink": z.string().max(16384).optional(),
});
export type OutlookArchiveMessage = z.infer<typeof archiveMessageSchema>;
export type OutlookArchivePage = {
  messages: OutlookArchiveMessage[];
  cursor: string | null;
};

export class OutlookArchiveError extends Error {
  constructor(
    message: string,
    readonly retryAt?: Date,
  ) {
    super(message);
    this.name = "OutlookArchiveError";
  }
}

function archiveUrl(cursor: string | null): URL {
  if (cursor !== null) {
    const url = URL.canParse(cursor) ? new URL(cursor) : null;
    if (
      !url ||
      url.origin !== "https://graph.microsoft.com" ||
      url.username ||
      url.password ||
      url.hash ||
      !/^\/v1\.0\/(?:me|users\/[^/]+|users\('[^']+'\))\/messages$/i.test(
        url.pathname,
      )
    )
      throw new OutlookArchiveError(
        "Outlook devolvió un enlace de continuación no válido.",
      );
    return url;
  }
  const url = new URL(`${GRAPH_ROOT}/me/messages`);
  url.searchParams.set("$top", String(ARCHIVE_PAGE_SIZE));
  url.searchParams.set("$select", MESSAGE_FIELDS);
  url.searchParams.set("$orderby", "receivedDateTime desc");
  return url;
}

/** Internal import path. Follow Graph's opaque continuation with the same mailbox credential. */
export async function readOutlookArchivePage(
  token: string | undefined,
  cursor: string | null,
): Promise<OutlookArchivePage> {
  if (!token)
    throw new OutlookArchiveError("Vuelve a conectar esta cuenta de Outlook.");
  const url = archiveUrl(cursor);
  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Prefer: 'IdType="ImmutableId"',
    },
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  }).catch(() => {
    throw new OutlookArchiveError(
      "No se pudo consultar Outlook. La importación se reintentará.",
      new Date(Date.now() + 15_000),
    );
  });
  if (!response.ok) {
    const retryAfter = response.headers.get("Retry-After");
    if (response.status === 429 || response.status >= 500) {
      const seconds =
        retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) : null;
      const date = retryAfter ? Date.parse(retryAfter) : Number.NaN;
      const delay =
        seconds !== null
          ? seconds * 1000
          : Number.isFinite(date)
            ? date - Date.now()
            : 30_000;
      throw new OutlookArchiveError(
        "Outlook pidió esperar. La importación continuará automáticamente.",
        new Date(Date.now() + Math.max(1000, Math.min(86_400_000, delay))),
      );
    }
    throw new OutlookArchiveError(
      `Outlook rechazó la importación (HTTP ${response.status}).`,
    );
  }
  const data = archivePageSchema.safeParse(
    await response.json().catch(() => null),
  );
  if (!data.success)
    throw new OutlookArchiveError(
      "Outlook devolvió una página de correos no válida.",
    );
  const next = data.data["@odata.nextLink"] ?? null;
  if (next !== null) {
    archiveUrl(next);
    if (next === cursor)
      throw new OutlookArchiveError(
        "Outlook repitió la misma página de correos.",
      );
  }
  return { messages: data.data.value, cursor: next };
}

/** The memory importer must distinguish a complete inbox response from a cut JSON string. */
export function isCompleteOutlookInbox(content: string): boolean {
  const start = `${untrustedNotice("Outlook content")}\n<${UNTRUSTED_TAG} source="Outlook">\n`;
  const end = `\n</${UNTRUSTED_TAG}>`;
  if (!content.startsWith(start) || !content.endsWith(end)) return false;
  try {
    return inboxResultSchema.safeParse(
      JSON.parse(content.slice(start.length, -end.length)),
    ).success;
  } catch {
    return false;
  }
}

function failure(text: string): McpCallResult {
  return { text, isError: true, truncated: false };
}

export async function callTool(
  connection: { token?: string },
  toolName: string,
  args: Record<string, unknown>,
  viewer = false,
): Promise<McpCallResult & { outlookMessage?: OutlookMessageBody }> {
  if (!connection.token)
    return failure("Conecta tu cuenta de Outlook primero.");

  let url: URL;
  if (toolName === OUTLOOK_LIST_MESSAGES) {
    const parsed = listInput.safeParse(args);
    if (!parsed.success)
      return failure("Los filtros de Outlook no son válidos.");
    const { maxResults = 10, unreadOnly, receivedAfter } = parsed.data;
    url = new URL(`${GRAPH_ROOT}/me/mailFolders/inbox/messages`);
    url.searchParams.set("$top", String(maxResults));
    url.searchParams.set("$orderby", "receivedDateTime desc");
    url.searchParams.set("$select", MESSAGE_FIELDS);
    if (receivedAfter || unreadOnly) {
      // Graph requires the ordered property to appear before other properties in a filter.
      const from = receivedAfter
        ? new Date(receivedAfter).toISOString()
        : "1900-01-01T00:00:00Z";
      url.searchParams.set(
        "$filter",
        `receivedDateTime ge ${from}${unreadOnly ? " and isRead eq false" : ""}`,
      );
    }
  } else if (toolName === OUTLOOK_READ_MESSAGE) {
    const parsed = readInput.safeParse(args);
    if (!parsed.success)
      return failure("El identificador del correo no es válido.");
    url = new URL(
      `${GRAPH_ROOT}/me/messages/${encodeURIComponent(parsed.data.messageId)}`,
    );
    url.searchParams.set("$select", `${MESSAGE_FIELDS},body`);
  } else {
    return failure("Outlook solo admite listar y leer correos.");
  }

  try {
    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${connection.token}`,
        Prefer: 'outlook.body-content-type="text", IdType="ImmutableId"',
      },
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok)
      return failure(`Outlook rechazó la consulta (HTTP ${response.status}).`);

    const data: unknown = await response.json();
    if (toolName === OUTLOOK_LIST_MESSAGES) {
      const inbox = inboxSchema.safeParse(data);
      if (!inbox.success)
        return failure("Outlook devolvió una bandeja de entrada no válida.");
      return {
        text: markUntrusted(
          JSON.stringify({ messages: inbox.data.value.slice(0, MAX_RESULTS) }),
          "Outlook",
        ),
        isError: false,
        truncated: false,
      };
    }

    const message = messageSchema.safeParse(data);
    if (!message.success)
      return failure("Outlook devolvió un correo no válido.");
    const { body, ...metadata } = message.data;
    const plainText = body?.contentType.toLowerCase() === "text";
    const text = plainText ? body.content : (metadata.bodyPreview ?? "");
    const limit = viewer ? VIEWER_BODY_LIMIT : BODY_LIMIT;
    const truncated = text.length > limit;
    if (viewer)
      return {
        text: "",
        isError: false,
        truncated,
        outlookMessage: {
          body: text.slice(0, limit),
          bodyTruncated: truncated || (!plainText && !!text),
        },
      };
    return {
      text: markUntrusted(
        JSON.stringify({
          ...metadata,
          body: text.slice(0, limit),
          bodyTruncated: truncated,
        }),
        "Outlook",
      ),
      isError: false,
      truncated,
    };
  } catch {
    return failure("No se pudo completar la consulta a Outlook.");
  }
}
