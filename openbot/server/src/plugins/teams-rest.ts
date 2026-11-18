import type { McpCallResult, McpTool } from "./mcp";

const string = { type: "string" };
const page = {
  pageUrl: {
    type: "string",
    description:
      "nextPageUrl devuelta por esta misma herramienta; omitir en la primera página.",
  },
};
const definitions = [
  ["teams_get_profile", "Comprueba la cuenta Microsoft 365 conectada.", {}, []],
  [
    "teams_list_chats",
    "Lista tus chats de Teams (hasta 50 por página).",
    page,
    [],
  ],
  [
    "teams_read_chat",
    "Lee mensajes de un chat de Teams identificado; devuelve la página siguiente si existe.",
    { chatId: string, ...page },
    ["chatId"],
  ],
  [
    "teams_list_teams",
    "Lista los equipos de Teams a los que perteneces.",
    page,
    [],
  ],
  [
    "teams_list_channels",
    "Lista canales de un equipo.",
    { teamId: string, ...page },
    ["teamId"],
  ],
  [
    "teams_read_channel",
    "Lee mensajes de un canal. Requiere consentimiento de la organización para ChannelMessage.Read.All.",
    { teamId: string, channelId: string, ...page },
    ["teamId", "channelId"],
  ],
  [
    "teams_send_chat_message",
    "Envía texto al chat indicado solo cuando la persona pida ese envío. La política de aprobación sigue vigente.",
    { chatId: string, content: { type: "string", maxLength: 10000 } },
    ["chatId", "content"],
  ],
  [
    "teams_send_channel_message",
    "Publica texto en el canal indicado solo cuando la persona pida esa publicación. La política de aprobación sigue vigente.",
    {
      teamId: string,
      channelId: string,
      content: { type: "string", maxLength: 10000 },
    },
    ["teamId", "channelId", "content"],
  ],
] as const;
export const teamsWriteTools = [
  "teams_send_chat_message",
  "teams_send_channel_message",
];
export const teamsReadTools = definitions
  .map(([name]) => name)
  .filter((name) => !teamsWriteTools.includes(name));
export const listNeedsCredential = false;
export async function listTools(): Promise<McpTool[]> {
  return definitions.map(([name, description, properties, required]) => ({
    name,
    description,
    inputSchema: {
      type: "object",
      properties,
      required: [...required],
      additionalProperties: false,
    },
  }));
}
const answer = (value: unknown, isError = false): McpCallResult => ({
  text: typeof value === "string" ? value : JSON.stringify(value),
  isError,
  truncated: false,
});
export async function callTool(
  connection: { url: string; token?: string },
  toolName: string,
  args: Record<string, unknown>,
): Promise<McpCallResult> {
  const definition = definitions.find(([name]) => name === toolName);
  if (!definition) return answer("Herramienta de Teams desconocida.", true);
  if (!connection.token)
    return answer("Conecta tu cuenta de Microsoft 365 para usar Teams.", true);
  for (const key of definition[3])
    if (typeof args[key] !== "string" || !(args[key] as string).trim())
      return answer(`Falta ${key}.`, true);
  const id = (key: string) => encodeURIComponent(String(args[key] ?? ""));
  let path: string;
  switch (toolName) {
    case "teams_get_profile":
      path = "/me";
      break;
    case "teams_list_chats":
      path = "/me/chats";
      break;
    case "teams_list_teams":
      path = "/me/joinedTeams";
      break;
    case "teams_list_channels":
      path = `/teams/${id("teamId")}/channels`;
      break;
    case "teams_read_channel":
    case "teams_send_channel_message":
      path = `/teams/${id("teamId")}/channels/${id("channelId")}/messages`;
      break;
    default:
      path = `/chats/${id("chatId")}/messages`;
  }
  const write = teamsWriteTools.includes(toolName);
  if (
    write &&
    (String(args.content).length > 10000 || args.pageUrl !== undefined)
  )
    return answer(
      "El mensaje excede 10000 caracteres o incluye una página inválida.",
      true,
    );
  const url = new URL(`https://graph.microsoft.com/v1.0${path}`);
  if (args.pageUrl !== undefined) {
    try {
      const next = new URL(String(args.pageUrl));
      if (
        next.origin !== url.origin ||
        next.pathname !== url.pathname ||
        next.username ||
        next.password ||
        next.hash
      )
        return answer(
          "La página debe pertenecer al mismo recurso de Microsoft Graph.",
          true,
        );
      url.search = next.search;
    } catch {
      return answer("La página no es válida.", true);
    }
  } else if (toolName === "teams_get_profile")
    url.searchParams.set("$select", "id,displayName,userPrincipalName");
  else if (
    ["teams_list_chats", "teams_read_chat", "teams_read_channel"].includes(
      toolName,
    )
  )
    url.searchParams.set("$top", "25");
  try {
    const response = await fetch(url, {
      method: write ? "POST" : "GET",
      redirect: "error",
      headers: {
        authorization: `Bearer ${connection.token}`,
        ...(write ? { "content-type": "application/json" } : {}),
      },
      ...(write
        ? {
            body: JSON.stringify({
              body: { contentType: "text", content: args.content },
            }),
          }
        : {}),
      signal: AbortSignal.timeout(30_000),
    });
    const data = (await response.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (!response.ok) {
      const error = data?.error as
        | { code?: string; message?: string }
        | undefined;
      return answer(
        `Teams rechazó la operación (${response.status}, ${error?.code ?? "sin código"}). ${response.status === 403 ? "Puede requerir consentimiento del administrador o una licencia de Teams para esta cuenta." : (error?.message ?? "No se pudo completar la petición.").slice(0, 400)}`,
        true,
      );
    }
    if (!data) return answer("Teams no devolvió JSON válido.", true);
    // Project bounded fields; never return Graph's entire expanded resources.
    const project = (row: Record<string, unknown>) => {
      const body = row.body as
        | { contentType?: unknown; content?: unknown }
        | undefined;
      return Object.fromEntries(
        Object.entries({
          id: row.id,
          displayName: row.displayName,
          userPrincipalName: row.userPrincipalName,
          topic: row.topic,
          chatType: row.chatType,
          description:
            typeof row.description === "string"
              ? row.description.slice(0, 2000)
              : undefined,
          webUrl: row.webUrl,
          createdDateTime: row.createdDateTime,
          lastModifiedDateTime: row.lastModifiedDateTime,
          from: row.from,
          ...(body
            ? {
                body: {
                  contentType: body.contentType,
                  content: String(body.content ?? "").slice(0, 4000),
                  truncated: String(body.content ?? "").length > 4000,
                },
              }
            : {}),
        }).filter(([, value]) => value !== undefined),
      );
    };
    return answer(
      Array.isArray(data.value)
        ? {
            items: data.value.slice(0, 50).map(project),
            truncated: data.value.length > 50,
            returnedByProvider: data.value.length,
            nextPageUrl: data["@odata.nextLink"] ?? null,
          }
        : project(data),
    );
  } catch {
    return answer(
      write
        ? "No se confirmó el envío. Consulta el chat o canal antes de repetir para evitar duplicados."
        : "Teams no respondió; vuelve a intentar la lectura.",
      true,
    );
  }
}
