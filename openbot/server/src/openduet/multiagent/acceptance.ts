import type { Outcome, TaskState, Verdict } from "./contracts";
import { receiptObject } from "./receipt";

// Undefined means that the free-text criteria still require independent review.
export function checkAcceptance(
  task: TaskState,
  outcome: Outcome,
): Verdict | undefined {
  if (!task.checks?.length) return;
  const calls = task.checkpoint?.calls ?? [];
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
      const call = calls.findLast(
        (c) => c.name === "computer_read_file" && c.args.path === check.path,
      );
      const receipt = call && receiptObject(call, { allowTruncated: true });
      passed =
        receipt?.ok === true &&
        receipt.path === check.path &&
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
