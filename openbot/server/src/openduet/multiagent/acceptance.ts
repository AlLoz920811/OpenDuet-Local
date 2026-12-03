import type { Outcome, TaskState, Verdict } from "./contracts";
import { toolNameFor } from "../../plugins/plugin-store/model";
import { receiptObject } from "./receipt";
import { apolloLookupTool, scoutPublicSearch } from "./scout";

// Plans may name the container mount, while computer_read_file returns a relative path.
function workspaceFileKey(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const path = value.startsWith("/workspace/") ? value.slice("/workspace/".length) : value;
  if (!path || path.startsWith("/") || path.endsWith("/") || /[\\\x00]/.test(path) || /^[A-Za-z]:/.test(path)) return;
  const parts = path.split("/");
  if (parts.includes("..")) return;
  return parts.filter(part => part && part !== ".").join("/") || undefined;
}

// Undefined means that the free-text criteria still require independent review.
export function checkAcceptance(
  task: TaskState,
  outcome: Outcome,
): Verdict | undefined {
  const calls = task.checkpoint?.calls ?? [];
  if (task.role === "scout_prospector" && !calls.some(call =>
    call.name === apolloLookupTool && Array.isArray(receiptObject(call)?.organizations)))
    return { accepted: false, feedback: "Falta un recibo válido de la consulta MCP de Apollo." };
  if (task.role === "scout_verifier") {
    const observed = new Set<string>();
    for (const call of calls.filter(call => call.name === scoutPublicSearch)) {
      const receipt = receiptObject(call);
      if (receipt?.searched !== true || !Array.isArray(receipt.sources)) continue;
      for (const source of receipt.sources)
        if (typeof source?.url === "string") observed.add(source.url);
    }
    if (!outcome.evidence.length || outcome.evidence.some(url => !observed.has(url)))
      return { accepted: false, feedback: "La evidencia debe contener las URL exactas observadas por la búsqueda pública de Scout." };
  }
  const statusTool = toolNameFor("blender-local/status");
  if (task.role === "modelador" && task.requiredTools?.includes(statusTool) &&
      !calls.some(call => call.name === statusTool && typeof receiptObject(call)?.blenderAvailable === "boolean"))
    return { accepted: false, feedback: "Falta el recibo del estado del conector 3D. Consúltalo y conserva la recomendación solicitada." };
  if (!task.checks?.length) return;
  for (const check of task.checks) {
    let passed = false;
    let description: string;
    if (check.kind === "json_object") {
      description = "El texto del resultado debe ser un objeto JSON válido.";
      try {
        const parsed: unknown = JSON.parse(outcome.text);
        passed =
          parsed !== null &&
          typeof parsed === "object" &&
          !Array.isArray(parsed);
      } catch {
        /* A malformed result fails this criterion. */
      }
    } else if (check.kind === "file_exists") {
      description = `Falta una lectura comprobada del archivo ${check.path}.`;
      const key = workspaceFileKey(check.path);
      const call = calls.findLast(
        (c) => key !== undefined && c.name === "computer_read_file" && workspaceFileKey(c.args.path) === key,
      );
      const receipt = call && receiptObject(call, { allowTruncated: true });
      passed =
        receipt?.ok === true &&
        workspaceFileKey(receipt.path) === key &&
        typeof receipt.bytes === "number" &&
        Number.isSafeInteger(receipt.bytes) &&
        receipt.bytes >= 0;
    } else {
      description = `Falta el ID solicitado en el campo ${check.field} de un recibo de ${check.tool}.`;
      passed = calls.some((call) => {
        if (call.name !== check.tool) return false;
        const receipt = receiptObject(call);
        return (
          !!receipt &&
          Object.hasOwn(receipt, check.field) &&
          receipt[check.field] === check.expected
        );
      });
    }
    if (!passed) return { accepted: false, feedback: description };
  }
  if (!task.acceptance.length)
    return {
      accepted: true,
      feedback: `Verificación automática completada (${task.checks.length} criterios).`,
    };
}

/** A checks-only verdict attests just these facts, not adjacent claims from the specialist. */
export function checkedOutcome(task: TaskState, outcome: Outcome): Outcome {
  const evidence: string[] = [];
  const artifacts: string[] = [];
  let keepJson = false;
  for (const check of task.checks ?? []) {
    if (check.kind === "observed_id")
      evidence.push(`${check.tool} → ${check.field} = ${check.expected}`);
    if (check.kind === "file_exists") {
      evidence.push(`Archivo leído: ${check.path}`);
      artifacts.push(check.path);
    }
    if (check.kind === "json_object") {
      evidence.push("El resultado tiene formato de objeto JSON.");
      keepJson = true;
    }
  }
  return {
    text: keepJson ? outcome.text : evidence.join("\n"),
    evidence,
    artifacts,
  };
}
