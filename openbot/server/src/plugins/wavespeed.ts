import { z } from "zod";
import * as mcp from "./mcp";
import { creativeWaveModels } from "./creative-media-models";

export const waveMcpReads = ["list_models", "get_model_schema", "get_price", "get_balance", "get_prediction", "list_predictions"] as const;
export const waveMcpWrites = ["create_upload", "run_model", "generate_image", "generate_video"] as const;
const apiModels = {
  api_generate_avatar: "kwaivgi/kling-v2-ai-avatar-pro",
  api_extend_video: "wavespeed-ai/minimax-h3/video-extend",
  api_edit_video: "kwaivgi/kling-video-o3-pro/video-edit",
  api_generate_clip: "bytedance/seedance-2.5/text-to-video",
} as const;
export const waveApiReads = ["api_quote", "api_result"] as const;
export const waveApiWrites = ["api_create_upload", ...Object.keys(apiModels)] as const;

const input = z.record(z.string(), z.unknown()).refine(
  (value) => JSON.stringify(value).length <= 24_000,
  "La solicitud supera el tamaño admitido.",
);
const result = z.object({ id: z.string().regex(/^[a-zA-Z0-9_-]{1,120}$/) }).strict();
const packageOrder = z.object({ model: z.string().refine(name => creativeWaveModels.has(name)), input, wait_seconds: z.literal(0) }).strict();
const quote = z.object({ model: z.string().refine((name) => creativeWaveModels.has(name) || Object.values(apiModels).some((id) => id === name)), input }).strict();
const nativeRunTool: mcp.ListedTool = {
  name: "run_model", description: "Envía una generación preparada y aprobada de Motion Creative.",
  inputSchema: z.toJSONSchema(packageOrder) as mcp.ListedTool["inputSchema"],
};
const submission = z.object({ input }).strict();
const upload = z.object({
  filename: z.string().max(160).regex(/^[^/\\\r\n]+$/),
  content_type: z.string().regex(/^(image|audio|video)\/[a-zA-Z0-9.+-]+$/),
  size: z.number().int().positive().max(200 * 1024 * 1024),
}).strict();

type Connection = Parameters<typeof mcp.callTool>[0] & { actorId?: string; creativeMediaNative?: true };
const binding = z.object({ ownerId: z.string().min(1), apiKey: z.string().min(1) }).strict();
function account(connection: Connection, checkOwner: boolean) {
  const saved = binding.parse(JSON.parse(connection.token ?? "{}"));
  if (checkOwner && saved.ownerId !== connection.actorId)
    throw new Error("La sesión de WaveSpeedAI pertenece al propietario configurado.");
  return { ...connection, token: saved.apiKey };
}
const supported = new Set<string>([...waveMcpReads, ...waveMcpWrites]);
const apiTools: mcp.ListedTool[] = [
  { name: "api_quote", description: "Cotiza el modelo con los mismos parámetros que se enviarán.", inputSchema: z.toJSONSchema(quote) as mcp.ListedTool["inputSchema"] },
  { name: "api_result", description: "Consulta una predicción existente por su ID.", inputSchema: z.toJSONSchema(result) as mcp.ListedTool["inputSchema"] },
  { name: "api_create_upload", description: "Solicita una URL temporal para subir un archivo de referencia autorizado. Usa PUT a esa URL para terminar la carga.", inputSchema: z.toJSONSchema(upload) as mcp.ListedTool["inputSchema"] },
  ...Object.entries(apiModels).map(([name, model]) => ({
    name, description: "Envía una sola predicción de " + model + ". Devuelve el ID para consultar api_result.",
    inputSchema: z.toJSONSchema(submission) as mcp.ListedTool["inputSchema"],
  })),
];

export const listNeedsCredential = true;

export async function listTools(connection: Connection) {
  const authenticated = account(connection, false);
  const native = await mcp.listTools(authenticated).catch(() => []);
  const listed = native.filter(({ name }) => supported.has(name));
  return [...listed, ...apiTools, ...(!listed.some(tool => tool.name === "run_model") ? [nativeRunTool] : [])];
}

export async function callTool(connection: Connection, name: string, args: Record<string, unknown>): Promise<mcp.McpCallResult> {
  const authenticated = account(connection, true);
  // Immediate submissions for this catalog use the native transport to preserve HTTP rejection codes.
  const order = connection.creativeMediaNative && name === "run_model" ? packageOrder.parse(args) : undefined;
  if (supported.has(name) && !order) return mcp.callTool(authenticated, name, args);
  let route: string;
  let body: unknown;
  if (order) {
    route = order.model;
    body = order.input;
  } else if (name === "api_quote") {
    const parsed = quote.parse(args);
    route = "model/price";
    body = { model_id: parsed.model, input: parsed.input };
  } else if (name === "api_result") {
    route = "predictions/" + result.parse(args).id + "/result";
  } else if (name === "api_create_upload") {
    route = "media/uploads";
    body = upload.parse(args);
  } else if (Object.hasOwn(apiModels, name)) {
    route = apiModels[name as keyof typeof apiModels];
    body = submission.parse(args).input;
  } else {
    throw new Error("Operación de WaveSpeedAI fuera del catálogo.");
  }
  const creativeQuote = connection.creativeMediaNative && name === "api_quote";
  const balanceCheck = creativeQuote ? fetch("https://api.wavespeed.ai/api/v3/balance", {
    headers: { authorization: mcp.authorizationHeader(authenticated.token) }, redirect: "error", signal: AbortSignal.timeout(5_000),
  }).then(async response => response.ok ? z.object({ data: z.object({ balance: z.number().finite() }) }).safeParse(await response.json()).data?.data.balance : undefined)
    .catch(() => undefined) : undefined;
  const response = await fetch("https://api.wavespeed.ai/api/v3/" + route, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: mcp.authorizationHeader(authenticated.token), "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(creativeQuote ? 5_000 : 30_000),
  });
  if (!response.ok) throw new mcp.McpServerError("WaveSpeedAI devolvió HTTP " + response.status, response.status);
  const data: { code?: number } = await response.json();
  if (typeof data.code === "number" && data.code >= 400)
    throw new mcp.McpServerError("WaveSpeedAI devolvió código " + data.code, data.code);
  const balance = await balanceCheck;
  return { ...mcp.resultText([], balance === undefined ? data : { ...data, available_balance: balance }), isError: false };
}
