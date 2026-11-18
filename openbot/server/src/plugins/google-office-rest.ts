import { driveCommentContent } from "./drive-comment-content";
import { MAX_RESULT_CHARS, type McpCallResult, type McpTool } from "./mcp";

const str = { type: "string" };
// Preserve Google's open request union through the model's strict schema conversion.
const batchRequests = {
  type: "string",
  minLength: 2,
  maxLength: 100000,
  description:
    'Cadena JSON que codifica un array de 1 a 100 requests oficiales, hasta 100 KB. Cada request contiene una operación con su payload objeto; ejemplo Docs: [{"insertText":{"text":"Prueba","location":{"index":1}}}].',
};
function tool(
  name: string,
  description: string,
  properties: Record<string, unknown>,
  required = Object.keys(properties),
): McpTool {
  return {
    name,
    description,
    inputSchema: {
      type: "object",
      properties,
      required,
      additionalProperties: false,
    },
  };
}
const file = { fileId: str };
const revision = { ...file, requiredRevisionId: str, requests: batchRequests };
export const OFFICE_TOOLS: McpTool[] = [
  tool(
    "create_folder",
    "Crea una carpeta privada en Drive. No cambia permisos.",
    { name: str, parentId: str },
    ["name"],
  ),
  tool(
    "copy_file",
    "Copia un archivo de Drive con otro nombre.",
    { ...file, name: str, parentId: str },
    ["fileId", "name"],
  ),
  tool("rename_file", "Renombra un archivo identificado de Drive.", {
    ...file,
    name: str,
  }),
  tool(
    "move_file",
    "Mueve un archivo a una carpeta existente; lee sus padres primero.",
    { ...file, parentId: str },
  ),
  tool(
    "get_document",
    "Lee Google Docs, sus pestañas y revisionId. Usa fields para acotar documentos grandes.",
    { ...file, fields: str },
    ["fileId"],
  ),
  tool("create_document", "Crea un documento de Google Docs vacío y privado.", {
    title: str,
  }),
  tool(
    "batch_update_document",
    "Edita texto, tablas y formato de Docs. Lee primero y pasa su revisionId para evitar sobrescribir cambios concurrentes. Envía requests como una cadena JSON con el array de operaciones oficiales de Docs.",
    revision,
  ),
  tool(
    "get_spreadsheet",
    "Lee metadatos, hojas y formatos de Google Sheets. Los valores se leen con read_sheet_range.",
    { ...file, fields: str },
    ["fileId"],
  ),
  tool("create_spreadsheet", "Crea un archivo nativo de Google Sheets.", {
    title: str,
  }),
  tool(
    "read_sheet_range",
    "Lee valores de un rango A1 acotado, por ejemplo 'Hoja 1'!A1:D20.",
    { ...file, range: str },
  ),
  tool(
    "update_sheet_range",
    "Actualiza un rango exacto de Sheets. RAW guarda valores literales; USER_ENTERED interpreta fórmulas. No cambia otras celdas.",
    {
      ...file,
      range: str,
      values: {
        type: "array",
        items: {
          type: "array",
          items: { type: ["string", "number", "boolean", "null"] },
        },
      },
      valueInputOption: { type: "string", enum: ["RAW", "USER_ENTERED"] },
    },
    ["fileId", "range", "values"],
  ),
  tool(
    "batch_update_spreadsheet",
    "Modifica estructura y formato de Sheets mediante requests oficiales; no comparte ni borra el archivo. Envía requests como una cadena JSON con el array de operaciones oficiales de Sheets.",
    { ...file, requests: batchRequests },
  ),
  tool(
    "get_presentation",
    "Lee diapositivas, elementos y revisionId de Google Slides. Usa fields para acotar.",
    { ...file, fields: str },
    ["fileId"],
  ),
  tool(
    "create_presentation",
    "Crea una presentación nativa de Google Slides.",
    { title: str },
  ),
  tool(
    "batch_update_presentation",
    "Edita diapositivas, texto, tablas y formato. Requiere revisionId obtenido al leer la presentación. Envía requests como una cadena JSON con el array de operaciones oficiales de Slides.",
    revision,
  ),
  tool(
    "list_comments",
    "Lee comentarios y respuestas de un archivo de Drive, con paginación.",
    { ...file, pageToken: str },
    ["fileId"],
  ),
  tool(
    "create_comment",
    "Comenta un archivo después de leerlo. El cuerpo guardado combina location, un salto de línea, Cita: «quote», dos saltos de línea y content. content es el mensaje, no el cuerpo completo; verifica el texto compuesto. quotedFileContent también conserva quote. El comentario puede aparecer sin anclaje visual.",
    { ...file, location: str, quote: str, content: str },
  ),
  tool("reply_comment", "Responde a un comentario previamente leído.", {
    ...file,
    commentId: str,
    content: str,
  }),
  tool(
    "resolve_comment",
    "Resuelve un comentario identificado mediante una respuesta de resolución.",
    { ...file, commentId: str, content: str },
  ),
];
export const OFFICE_READ_TOOLS = [
  "get_document",
  "get_spreadsheet",
  "read_sheet_range",
  "get_presentation",
  "list_comments",
];
export const OFFICE_WRITE_TOOLS = OFFICE_TOOLS.map((t) => t.name).filter(
  (n) => !OFFICE_READ_TOOLS.includes(n),
);

function text(args: Record<string, unknown>, key: string, max = 10000): string {
  const value = args[key];
  if (typeof value !== "string" || !value.trim() || value.length > max)
    throw new Error(`Falta ${key} o excede ${max} caracteres.`);
  return value;
}
function id(args: Record<string, unknown>, key = "fileId") {
  const value = text(args, key, 256);
  if (!(key === "commentId" ? /^[\w-][\w.-]*$/ : /^[\w-]+$/).test(value))
    throw new Error(`Identificador ${key} inválido.`);
  return value;
}
function parseBatchRequests(value: unknown): Record<string, unknown>[] {
  const invalid = () =>
    new Error(
      "Envía requests como una cadena JSON con 1 a 100 objetos, cada uno con una operación y su payload objeto, hasta 100 KB.",
    );
  // Normalize legacy API arrays too, so omitted/non-JSON values cannot pass validation.
  let encoded: string | undefined;
  try {
    encoded = typeof value === "string" ? value : JSON.stringify(value);
  } catch {
    throw invalid();
  }
  if (!encoded || new TextEncoder().encode(encoded).byteLength > 100000)
    throw invalid();
  let requests: unknown;
  try {
    requests = JSON.parse(encoded);
  } catch {
    throw invalid();
  }
  if (
    !Array.isArray(requests) ||
    requests.length < 1 ||
    requests.length > 100 ||
    requests.some((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return true;
      const entries = Object.entries(item);
      if (entries.length !== 1 || !entries[0][0].trim()) return true;
      const payload = entries[0][1];
      // Some operations use defaults (createSlide/addSheet). Google validates each payload.
      return !payload || typeof payload !== "object" || Array.isArray(payload);
    })
  )
    throw invalid();
  return requests;
}
export function boundedRange(value: string): { rows: number; columns: number } {
  const match =
    /(?:^|!)([A-Z]{1,3})([1-9]\d{0,6})(?::([A-Z]{1,3})([1-9]\d{0,6}))?$/i.exec(
      value,
    );
  if (!match || value.length > 250)
    throw new Error(
      "Usa un rango A1 acotado con filas, por ejemplo Hoja1!A1:D20.",
    );
  const col = (s: string) =>
    [...s.toUpperCase()].reduce((a, c) => a * 26 + c.charCodeAt(0) - 64, 0);
  const rows = Number(match[4] ?? match[2]) - Number(match[2]) + 1;
  const columns = col(match[3] ?? match[1]) - col(match[1]) + 1;
  if (rows < 1 || columns < 1 || rows * columns > 5000)
    throw new Error("El rango debe contener entre 1 y 5000 celdas.");
  return { rows, columns };
}

export async function callOfficeTool(
  connection: { token?: string },
  name: string,
  args: Record<string, unknown>,
): Promise<McpCallResult> {
  try {
    if (!connection.token)
      throw new Error("Conecta Google Drive con permiso de edición.");
    if (!OFFICE_TOOLS.some((t) => t.name === name))
      throw new Error("Herramienta de oficina desconocida.");
    const request = async (
      url: string,
      method = "GET",
      body?: unknown,
    ): Promise<{
      error?: { message?: string };
      parents?: string[];
      [key: string]: unknown;
    }> => {
      const response = await fetch(url, {
        method,
        redirect: "error",
        headers: {
          authorization: `Bearer ${connection.token}`,
          "content-type": "application/json",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(30000),
      });
      const data = (await response.json()) as {
        error?: { message?: string };
        parents?: string[];
        [key: string]: unknown;
      };
      if (!response.ok)
        throw new Error(
          `Google HTTP ${response.status}: ${String(data.error?.message ?? "Solicitud rechazada").slice(0, 800)}`,
        );
      return data;
    };
    const drive = "https://www.googleapis.com/drive/v3/files";
    const fields = (url: string, defaults: string) =>
      `${url}${url.includes("?") ? "&" : "?"}fields=${encodeURIComponent(typeof args.fields === "string" ? text(args, "fields", 1000) : defaults)}`;
    const metadata = "id,name,mimeType,parents,webViewLink";
    let result: unknown;
    if (
      ["create_folder", "copy_file", "rename_file", "move_file"].includes(name)
    ) {
      const fileId = name === "create_folder" ? "" : id(args);
      const parent = args.parentId ? id(args, "parentId") : undefined;
      if (name === "create_folder")
        result = await request(fields(drive, metadata), "POST", {
          name: text(args, "name", 200),
          mimeType: "application/vnd.google-apps.folder",
          ...(parent ? { parents: [parent] } : {}),
        });
      if (name === "copy_file")
        result = await request(
          fields(`${drive}/${fileId}/copy?supportsAllDrives=true`, metadata),
          "POST",
          {
            name: text(args, "name", 200),
            ...(parent ? { parents: [parent] } : {}),
          },
        );
      if (name === "rename_file")
        result = await request(
          fields(`${drive}/${fileId}?supportsAllDrives=true`, metadata),
          "PATCH",
          { name: text(args, "name", 200) },
        );
      if (name === "move_file") {
        const destination = id(args, "parentId");
        const prior = await request(
          `${drive}/${fileId}?fields=parents&supportsAllDrives=true`,
        );
        result = await request(
          fields(
            `${drive}/${fileId}?supportsAllDrives=true&addParents=${destination}&removeParents=${encodeURIComponent((prior.parents ?? []).join(","))}`,
            metadata,
          ),
          "PATCH",
          {},
        );
      }
    } else if (name.includes("comment")) {
      const root = `${drive}/${id(args)}/comments`;
      const commentFields =
        "id,content,resolved,quotedFileContent,replies(id,content,action),createdTime";
      if (name === "list_comments")
        result = await request(
          fields(
            `${root}?pageSize=25${args.pageToken ? `&pageToken=${encodeURIComponent(text(args, "pageToken"))}` : ""}`,
            `nextPageToken,comments(${commentFields})`,
          ),
        );
      if (name === "create_comment")
        result = await request(fields(root, commentFields), "POST", {
          content: driveCommentContent(
            text(args, "location", 500),
            text(args, "quote", 4000),
            text(args, "content"),
          ),
          quotedFileContent: {
            mimeType: "text/plain",
            value: text(args, "quote", 4000),
          },
        });
      if (name === "reply_comment" || name === "resolve_comment")
        result = await request(
          fields(
            `${root}/${id(args, "commentId")}/replies`,
            "id,content,action",
          ),
          "POST",
          {
            content: text(args, "content"),
            ...(name === "resolve_comment" ? { action: "resolve" } : {}),
          },
        );
    } else {
      const sheets =
        name.includes("spreadsheet") || name.includes("sheet_range");
      const slides = name.includes("presentation");
      const root = sheets
        ? "https://sheets.googleapis.com/v4/spreadsheets"
        : slides
          ? "https://slides.googleapis.com/v1/presentations"
          : "https://docs.googleapis.com/v1/documents";
      if (name.startsWith("create_"))
        result = await request(
          fields(
            root,
            sheets
              ? "spreadsheetId,spreadsheetUrl,properties"
              : slides
                ? "presentationId,title,revisionId"
                : "documentId,title,revisionId",
          ),
          "POST",
          sheets
            ? { properties: { title: text(args, "title", 200) } }
            : { title: text(args, "title", 200) },
        );
      else {
        const url = `${root}/${id(args)}`;
        if (name.startsWith("get_"))
          result = await request(
            fields(
              `${url}${!sheets && !slides ? "?includeTabsContent=true" : ""}`,
              sheets
                ? "spreadsheetId,spreadsheetUrl,properties,sheets.properties"
                : slides
                  ? "presentationId,title,revisionId,pageSize,slides(objectId,pageElements)"
                  : "documentId,title,revisionId,tabs",
            ),
          );
        if (name.endsWith("sheet_range")) {
          const range = text(args, "range", 250);
          const bounds = boundedRange(range);
          const rangeUrl = `${url}/values/${encodeURIComponent(range)}`;
          if (name === "read_sheet_range") result = await request(rangeUrl);
          else {
            const values = args.values;
            if (
              !Array.isArray(values) ||
              !values.length ||
              values.length > bounds.rows ||
              values.some(
                (row) =>
                  !Array.isArray(row) ||
                  row.length > bounds.columns ||
                  row.some(
                    (v) =>
                      v !== null &&
                      !["string", "number", "boolean"].includes(typeof v),
                  ),
              )
            )
              throw new Error(
                "Los valores deben caber en el rango y contener solo valores escalares.",
              );
            const option = args.valueInputOption ?? "RAW";
            if (option !== "RAW" && option !== "USER_ENTERED")
              throw new Error("valueInputOption inválido.");
            if (JSON.stringify(values).length > 100000)
              throw new Error("Divide la escritura en rangos más pequeños.");
            result = await request(
              `${rangeUrl}?valueInputOption=${option}&includeValuesInResponse=true`,
              "PUT",
              { range, majorDimension: "ROWS", values },
            );
          }
        }
        if (name.startsWith("batch_update_")) {
          const requests = parseBatchRequests(args.requests);
          result = await request(`${url}:batchUpdate`, "POST", {
            requests,
            ...(!sheets
              ? {
                  writeControl: {
                    requiredRevisionId: text(args, "requiredRevisionId", 512),
                  },
                }
              : {}),
          });
        }
      }
    }
    if (result === undefined) throw new Error("Operación sin implementación.");
    const output = JSON.stringify(result);
    if (output.length > MAX_RESULT_CHARS)
      return {
        text: JSON.stringify({
          truncated: true,
          message:
            "Resultado grande: repite la lectura con fields o un rango más pequeño.",
          preview: output.slice(0, Math.floor((MAX_RESULT_CHARS - 1000) / 2)),
        }),
        isError: false,
        truncated: true,
      };
    return { text: output, isError: false, truncated: false };
  } catch (error) {
    return {
      text: error instanceof Error ? error.message : "Error en Google Office.",
      isError: true,
      truncated: false,
    };
  }
}
