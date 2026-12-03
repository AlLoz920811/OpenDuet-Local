import { roleName } from "@openbot/shared/agent-names";
import { creativeMediaNotices } from "../plugins/creative-media-models";
import { z } from "zod";
import {
  GEOSPATIAL_EVALUATION_UNAVAILABLE,
  GEOSPATIAL_UNAVAILABLE,
  MOTION_CREATIVE_UNAVAILABLE,
  ORCHESTRATION_UNAVAILABLE,
} from "./orchestration-failover";

export const outputLimitCause =
  "El modelo agotó el límite de tokens de salida antes de terminar la respuesta.";

export const supportNotices = [
  ORCHESTRATION_UNAVAILABLE,
  GEOSPATIAL_UNAVAILABLE,
  GEOSPATIAL_EVALUATION_UNAVAILABLE,
  MOTION_CREATIVE_UNAVAILABLE,
  ...creativeMediaNotices,
] as const;

const workflowTools = new Set([
  "run_multi_agent_workflow",
  "resume_multi_agent_workflow",
  "research_public_question",
]);
const failedDelivery = z.object({
  id: z.string().uuid(),
  status: z.enum(["failed", "waiting", "completed"]),
  delivery: z.object({
    phase: z.literal("failed"),
    text: z.string().min(1).max(12_000),
  }),
});

export function failureFields(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function safeToolName(value: unknown): string | undefined {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,160}$/.test(value)
    ? value
    : undefined;
}

/** Classify from diagnostics, but never quote a provider or tool's raw error payload. */
export function knownFailureCause(
  error: unknown,
  depth = 0,
): string | undefined {
  if (depth > 3) return;
  const { code, message, name, status, statusCode, cause } =
    failureFields(error);
  const text = [typeof error === "string" ? error : message, name, code]
    .filter((value): value is string => typeof value === "string")
    .join(" ")
    .slice(0, 2048);
  const reportedStatus =
    /\b(?:model (?:request failed|answered)|HTTP)\s*\(?(\d{3})\b/i.exec(
      text,
    )?.[1];
  const http =
    statusCode ??
    status ??
    (/^\d{3}$/.test(String(code))
      ? Number(code)
      : reportedStatus
        ? Number(reportedStatus)
        : undefined);
  if (
    /MAX_TOKENS|max[_ ]output[_ ]tokens|agotó (?:el límite de tokens de salida|la salida)|output (?:token )?limit|incomplete \(length\)/i.test(
      text,
    )
  )
    return outputLimitCause;
  if (
    /presupuesto de entrada|context_length|context window|límite de contexto|ModelInputBudgetError/i.test(
      text,
    )
  )
    return "La entrada superó el límite de contexto del modelo.";
  if (
    http === 408 ||
    http === 504 ||
    /timeout|timed? out|tiempo de espera|plazo de ejecución/i.test(text)
  )
    return "Se agotó el tiempo de espera.";
  if (
    http === 401 ||
    /auth_required|unauthenticated|authentication|autenticarse|credencial|credentials/i.test(
      text,
    )
  )
    return "La conexión no pudo autenticarse.";
  if (
    http === 403 ||
    /permission denied|access denied|forbidden|(?:sin|falta de) permisos|^Refused\./i.test(
      text,
    )
  )
    return "La operación fue rechazada por falta de permisos.";
  if (
    http === 429 ||
    /rate.limit|quota|cuota|presupuesto de tokens/i.test(text)
  )
    return "Se alcanzó un límite de cuota o de solicitudes.";
  if (
    (typeof http === "number" && http >= 500) ||
    /service.unavailable|temporarily unavailable|no estaba disponible|fuera de servicio/i.test(
      text,
    )
  )
    return "Un servicio necesario no estaba disponible.";
  if (
    /ENOTFOUND|ECONNRESET|ECONNREFUSED|network error|fetch failed|conexión interrumpida/i.test(
      text,
    )
  )
    return "Se interrumpió la conexión con un servicio.";
  if (/content.filter|content_filter/i.test(text))
    return "El proveedor filtró la respuesta.";
  if (/no usable response|sin entregar una respuesta utilizable/i.test(text))
    return "El modelo terminó sin entregar una respuesta utilizable.";
  if (
    /zoderror|esquema esperado|invalid json|JSON incompleto|formato inválido|validación|invalid argument/i.test(
      text,
    )
  )
    return "La operación devolvió datos incompletos o con un formato inválido.";
  if (/evaluation rejected|evaluador rechazó/i.test(text))
    return "El evaluador rechazó el resultado después de los intentos permitidos.";
  if (/step budget|agotó sus pasos/i.test(text))
    return "Se alcanzó el límite de pasos de la tarea.";
  const incident = /\breferencia ([a-f0-9]{10})\b/i.exec(text)?.[1];
  if (incident)
    return `Se registró un fallo de ejecución con referencia ${incident}.`;
  return knownFailureCause(cause, depth + 1);
}

export function decodedToolResult(content: unknown): unknown {
  for (let i = 0; typeof content === "string" && i < 3; i++) {
    if (content.length > 2_000_000 || !/^(?:\{|")/.test(content.trimStart()))
      break;
    try {
      content = JSON.parse(content);
    } catch {
      break;
    }
  }
  return content;
}

export function toolFailureCause(content: unknown): string | undefined {
  const receipt = decodedToolResult(content);
  const fields = failureFields(receipt);
  if (typeof receipt === "string") {
    if (/^Refused\./.test(receipt))
      return "La operación fue rechazada por los permisos o la política del workspace.";
    if (
      /^(?:Error: |The vendor reported an error:\r?\n|Error executing tool[: ])/i.test(
        receipt,
      )
    )
      return (
        knownFailureCause(receipt) ??
        "La herramienta devolvió un error de ejecución."
      );
  }
  if (
    fields.isError === true ||
    fields.ok === false ||
    fields.success === false ||
    (fields.status === "error" && fields.error)
  )
    return (
      knownFailureCause(fields.error) ??
      knownFailureCause(fields) ??
      "La herramienta devolvió un error de ejecución."
    );
}

function failedDelegationCause(content: unknown): string | undefined {
  const result = failureFields(content);
  if (result.status !== "not_delegated") return;
  const missing = Array.isArray(result.missingTools)
    ? result.missingTools
        .flatMap((value) =>
          typeof value === "string" && /^[a-zA-Z0-9_/-]{1,160}$/.test(value)
            ? [`\`${value}\``]
            : [],
        )
        .slice(0, 6)
    : [];
  const role = roleName(String(result.role));
  return missing.length
    ? `${role} no tenía acceso a las herramientas requeridas (${missing.join(", ")}).`
    : `El orquestador no pudo asignar la tarea a ${role}.`;
}

export function observedToolFailure(name: string, content: unknown) {
  const receipt = decodedToolResult(content);
  if (workflowTools.has(name)) {
    const delivery = failedDelivery.safeParse(receipt).data?.delivery.text;
    if (delivery) return { workflow: delivery };
    const cause = failedDelegationCause(receipt);
    if (cause) return { cause };
  }
  const cause = toolFailureCause(receipt);
  if (cause) return { cause: `**Herramienta \`${name}\`.** ${cause}` };
}
