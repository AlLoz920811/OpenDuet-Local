import { fileURLToPath } from "node:url";
import { boundedRange } from "./google-office-rest";
import { MAX_RESULT_CHARS, type McpCallResult, type McpTool } from "./mcp";

const string = { type: "string" };
const target = { workbook: string, sheet: string, range: string };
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
export const EXCEL_TOOLS: McpTool[] = [
  tool(
    "list_open_workbooks",
    "Lista libros de Excel abiertos en Windows y sus hojas. Elige el libro por ruta completa; no abre archivos.",
    {},
  ),
  tool(
    "read_range",
    "Lee valores, fórmulas y hash de un rango acotado del libro abierto.",
    target,
  ),
  tool(
    "write_range",
    "Edita un rango previamente leído. expectedHash impide sobrescribir cambios concurrentes. mode=values es literal; formulas admite fórmulas aritméticas locales.",
    {
      ...target,
      expectedHash: string,
      mode: { type: "string", enum: ["values", "formulas"] },
      values: {
        type: "array",
        items: {
          type: "array",
          items: { type: ["string", "number", "boolean", "null"] },
        },
      },
    },
  ),
  tool(
    "format_range",
    "Da formato al rango leído sin modificar otros rangos.",
    {
      ...target,
      expectedHash: string,
      style: {
        type: "object",
        properties: {
          bold: { type: "boolean" },
          fill: string,
          fontColor: string,
          numberFormat: string,
          autoFit: { type: "boolean" },
        },
        additionalProperties: false,
      },
    },
  ),
  tool(
    "recalculate_workbook",
    "Recalcula las hojas del libro identificado sin guardar.",
    { workbook: string },
  ),
  tool(
    "save_workbook",
    "Guarda el libro abierto en su ubicación actual. Rechaza libros nuevos sin ruta y solo lectura.",
    { workbook: string },
  ),
];
export const EXCEL_READ_TOOLS = ["list_open_workbooks", "read_range"];
export const EXCEL_WRITE_TOOLS = EXCEL_TOOLS.map((t) => t.name).filter(
  (n) => !EXCEL_READ_TOOLS.includes(n),
);
export const listNeedsCredential = false;
export async function listTools() {
  return EXCEL_TOOLS.map((t) => ({ ...t }));
}
export function validateExcelArguments(
  name: string,
  args: Record<string, unknown>,
) {
  if (!EXCEL_TOOLS.some((t) => t.name === name))
    throw new Error("Herramienta de Excel desconocida.");
  if (name === "list_open_workbooks") return;
  if (
    typeof args.workbook !== "string" ||
    !args.workbook.trim() ||
    args.workbook.length > 1000
  )
    throw new Error("Identifica el libro abierto por su ruta exacta.");
  if (!name.endsWith("range")) return;
  if (
    typeof args.sheet !== "string" ||
    !args.sheet ||
    typeof args.range !== "string" ||
    !/^[A-Z]+[1-9]\d*(?::[A-Z]+[1-9]\d*)?$/i.test(args.range)
  )
    throw new Error("Indica hoja y rango A1 local, sin nombres definidos.");
  const bounds = boundedRange(args.range);
  if (name === "read_range") return;
  if (
    typeof args.expectedHash !== "string" ||
    !/^[a-f0-9]{64}$/.test(args.expectedHash)
  )
    throw new Error("Lee el rango primero y proporciona expectedHash.");
  if (name === "format_range") {
    const style = args.style;
    if (!style || typeof style !== "object" || Array.isArray(style))
      throw new Error("Falta style.");
    for (const [key, value] of Object.entries(style)) {
      if (["bold", "autoFit"].includes(key) && typeof value === "boolean")
        continue;
      if (
        ["fill", "fontColor"].includes(key) &&
        typeof value === "string" &&
        /^#[a-f0-9]{6}$/i.test(value)
      )
        continue;
      if (
        key === "numberFormat" &&
        typeof value === "string" &&
        value.length < 120
      )
        continue;
      throw new Error("Formato no admitido.");
    }
    return;
  }
  if (args.mode !== "values" && args.mode !== "formulas")
    throw new Error("mode debe ser values o formulas.");
  const values = args.values;
  if (
    !Array.isArray(values) ||
    values.length !== bounds.rows ||
    values.some((row) => !Array.isArray(row) || row.length !== bounds.columns)
  )
    throw new Error("La matriz debe coincidir exactamente con el rango.");
  for (const row of values)
    for (const value of row) {
      if (
        value !== null &&
        !["string", "number", "boolean"].includes(typeof value)
      )
        throw new Error("Valor no escalar.");
      if (typeof value === "string" && value.length > 32767)
        throw new Error("Texto de celda demasiado largo.");
      if (
        args.mode === "formulas" &&
        typeof value === "string" &&
        value.startsWith("=")
      ) {
        // Allow local references/arithmetic and an explicit set of pure functions. Never DDE, web or macros.
        if (
          /[[\]|!@\\]/.test(value) ||
          /https?:|file:/.test(value.toLowerCase())
        )
          throw new Error(
            "No se permiten referencias externas ni funciones remotas.",
          );
        const allowed = new Set([
          "SUM",
          "AVERAGE",
          "MIN",
          "MAX",
          "COUNT",
          "COUNTA",
          "IF",
          "IFERROR",
          "ROUND",
          "ROUNDUP",
          "ROUNDDOWN",
          "ABS",
          "AND",
          "OR",
          "NOT",
          "SUMIF",
          "COUNTIF",
        ]);
        for (const match of value.matchAll(/([A-Z_][A-Z0-9_.]*)\s*\(/gi))
          if (!allowed.has(match[1].toUpperCase()))
            throw new Error(`Función no permitida: ${match[1]}`);
      }
    }
}
let queue: Promise<unknown> = Promise.resolve();
export async function callTool(
  connection: { actorId?: string; botId?: string },
  name: string,
  args: Record<string, unknown>,
): Promise<McpCallResult> {
  try {
    const owner = process.env.OPENDUET_EXCEL_OWNER_ID;
    if (!owner || connection.actorId !== owner || !connection.botId)
      throw new Error(
        "Excel local requiere el propietario configurado y un agente autorizado.",
      );
    if (process.platform !== "win32")
      throw new Error(
        "Excel abierto requiere que el servidor OpenDuet se ejecute en Windows.",
      );
    validateExcelArguments(name, args);
    const run = async () => {
      const child = Bun.spawn(
        [
          `${process.env.SystemRoot ?? "C:\\Windows"}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`,
          "-NoLogo",
          "-NoProfile",
          "-NonInteractive",
          "-STA",
          "-WindowStyle",
          "Hidden",
          "-File",
          fileURLToPath(new URL("./excel-live.ps1", import.meta.url)),
        ],
        { stdin: "pipe", stdout: "pipe", stderr: "pipe" },
      );
      child.stdin.write(JSON.stringify({ operation: name, args }));
      child.stdin.end();
      const timeout = setTimeout(() => child.kill(), 30000);
      try {
        const [out, err, code] = await Promise.all([
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
          child.exited,
        ]);
        if (code !== 0)
          throw new Error(
            `Puente Excel: ${err.slice(0, 800) || "tiempo agotado"}`,
          );
        const parsed = JSON.parse(out.replace(/^\uFEFF/, ""));
        if (out.length > MAX_RESULT_CHARS)
          return {
            text: JSON.stringify({
              message:
                "Resultado demasiado grande. Lee un rango más pequeño antes de editar.",
              truncated: true,
            }),
            isError: false,
            truncated: true,
          };
        return {
          text: JSON.stringify(parsed),
          isError: Boolean(parsed.error),
          truncated: false,
        };
      } finally {
        clearTimeout(timeout);
      }
    };
    const pending = queue.then(run, run);
    queue = pending.catch(() => {});
    return await pending;
  } catch (error) {
    return {
      text: error instanceof Error ? error.message : "Error en Excel local.",
      isError: true,
      truncated: false,
    };
  }
}
