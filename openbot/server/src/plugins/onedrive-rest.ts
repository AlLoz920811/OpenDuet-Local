import { z } from "zod";
import type { McpCallResult, McpTool } from "./mcp";

const graph = "https://graph.microsoft.com";
const drive = `${graph}/v1.0/me/drive`;
const fields = "id,name,webUrl,file,folder,size,lastModifiedDateTime";
const itemId = z
  .string()
  .max(512)
  .regex(/^(?!\.{1,2}$)[\w!.-]+$/);
const page = {
  cursor: z.string().min(1).max(4096).optional(),
  limit: z.number().int().min(1).max(50).optional(),
};
const tools = {
  onedrive_list_items: {
    description:
      "Lista archivos y carpetas de tu OneDrive. Omite folderId para la raíz. Repite el mismo folderId con el cursor devuelto para avanzar de página.",
    input: z.strictObject({ folderId: itemId.optional(), ...page }),
  },
  onedrive_search_items: {
    description:
      "Busca archivos y carpetas en tu OneDrive por texto. Repite la misma consulta con el cursor devuelto para avanzar de página.",
    input: z.strictObject({
      query: z.string().trim().min(1).max(200),
      ...page,
    }),
  },
  onedrive_get_item: {
    description:
      "Consulta los metadatos y el enlace de un elemento de OneDrive identificado en un resultado de búsqueda o listado.",
    input: z.strictObject({ itemId }),
  },
};

export const oneDriveReadTools = Object.keys(tools);
export const listNeedsCredential = false;

export async function listTools(): Promise<McpTool[]> {
  return Object.entries(tools).map(([name, { description, input }]) => ({
    name,
    description,
    inputSchema: z.toJSONSchema(input),
  }));
}

const driveItem = z.object({
  id: z.string(),
  name: z.string(),
  webUrl: z.url({ protocol: /^https$/ }).optional(),
  file: z.object({ mimeType: z.string().optional() }).optional(),
  folder: z.object({ childCount: z.number().optional() }).optional(),
  size: z.number().optional(),
  lastModifiedDateTime: z.string().optional(),
});
const drivePage = z.object({
  value: z.array(driveItem),
  "@odata.nextLink": z.string().optional(),
});

function result(value: unknown, isError = false): McpCallResult {
  return {
    text: typeof value === "string" ? value : JSON.stringify(value),
    isError,
    truncated: false,
  };
}

function nextCursor(link: string | undefined) {
  if (!link) return undefined;
  const url = URL.parse(link);
  if (url?.origin !== graph || url.username || url.password) return undefined;
  const token =
    url.searchParams.get("$skiptoken") ?? url.searchParams.get("$skipToken");
  return token && token.length <= 4096 ? token : undefined;
}

export async function callTool(
  connection: { token?: string },
  name: string,
  args: Record<string, unknown>,
): Promise<McpCallResult> {
  if (!connection.token) return result("Conecta tu cuenta de OneDrive.", true);

  let url: URL;
  let limit: number | undefined;
  let cursor: string | undefined;
  switch (name) {
    case "onedrive_get_item": {
      const { data } = tools[name].input.safeParse(args);
      if (!data)
        return result("Indica un identificador válido de OneDrive.", true);
      url = new URL(`${drive}/items/${encodeURIComponent(data.itemId)}`);
      break;
    }
    case "onedrive_list_items": {
      const { data } = tools[name].input.safeParse(args);
      if (!data)
        return result(
          "La carpeta o los datos de paginación no son válidos.",
          true,
        );
      url = new URL(
        data.folderId
          ? `${drive}/items/${encodeURIComponent(data.folderId)}/children`
          : `${drive}/root/children`,
      );
      ({ limit = 20, cursor } = data);
      break;
    }
    case "onedrive_search_items": {
      const { data } = tools[name].input.safeParse(args);
      if (!data)
        return result("Indica texto de búsqueda y una página válida.", true);
      const query = encodeURIComponent(
        data.query.replaceAll("'", "''"),
      ).replaceAll("'", "%27");
      url = new URL(`${drive}/root/search(q='${query}')`);
      ({ limit = 20, cursor } = data);
      break;
    }
    default:
      return result("Herramienta de OneDrive desconocida.", true);
  }
  url.searchParams.set("$select", fields);
  if (limit) url.searchParams.set("$top", String(limit));
  if (cursor) url.searchParams.set("$skiptoken", cursor);

  try {
    const response = await fetch(url, {
      headers: { authorization: `Bearer ${connection.token}` },
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      return result(
        response.status === 401 || response.status === 403
          ? "Microsoft no autorizó la lectura. Revisa la conexión y el permiso Files.Read."
          : `OneDrive rechazó la consulta (${response.status}).`,
        true,
      );
    }
    const body: unknown = await response.json();
    if (name === "onedrive_get_item") {
      const { data } = driveItem.safeParse(body);
      if (data) return result({ item: data });
    } else {
      const { data } = drivePage.safeParse(body);
      if (data) {
        const next = nextCursor(data["@odata.nextLink"]);
        return result({ items: data.value, ...(next ? { cursor: next } : {}) });
      }
    }
    return result(
      "OneDrive devolvió una respuesta de formato desconocido.",
      true,
    );
  } catch {
    return result("No se pudo completar la consulta de OneDrive.", true);
  }
}
