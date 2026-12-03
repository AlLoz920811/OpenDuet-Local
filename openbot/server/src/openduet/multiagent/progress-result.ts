import { publicWorkflow, type Workflow } from "./contracts";
import { creativeMediaNotices } from "../../plugins/creative-media-models";
import { roleName } from "@openbot/shared/agent-names";
import { knownFailureCause, safeToolName, supportNotices, toolFailureCause } from "../failure-summary";
import { GEOSPATIAL_EVALUATION_UNAVAILABLE, MOTION_CREATIVE_UNAVAILABLE } from "../orchestration-failover";
import { creativeImageAttachmentId, creativeImageAttachmentUrl } from "./creative-image-storage";

const receivedUnverified = "Recibí el video, pero no pude verificar todos los movimientos pedidos. Puedo volver a revisar ese mismo archivo.";
const unfinished = "No pude completar el video solicitado. Conservé el avance para retomar el trabajo.";
const unconfirmed = "No pude confirmar la entrega del video verificado. Conservé los recibos para revisarlo.";
const failedMessages = [receivedUnverified, unfinished, unconfirmed];

/** Earlier releases reused the assistant message ID when a failed delivery was resumed. */
export function legacyJoinedWorkflowId(answer: string | null) {
  if (!answer || !failedMessages.some(prefix => answer.startsWith(prefix) && answer !== prefix)) return;
  return /\[Ver video\]\(\/api\/multi-agent\/([0-9a-f-]{36})\/avatar\.mp4\)/i.exec(answer)?.[1];
}

export function recoverJoinedWorkflowAnswer(answer: string | null, run: Workflow) {
  if (!answer || legacyJoinedWorkflowId(answer) !== run.id) return answer;
  const delivery = avatarDelivery(run);
  if (delivery?.phase === "completed" && failedMessages.some(prefix => answer === prefix + delivery.text))
    return delivery.text;
  return answer;
}

function avatarDelivery(run: Workflow) {
  const image = run.tasks.find(task => task.id === "creative_image" && task.role === "artista");
  const imageUrl = image && creativeImageAttachmentUrl(creativeImageAttachmentId(run,run.id));
  const verifiedImage = imageUrl && image?.status === "completed" && image.verdict?.accepted && image.outcome?.artifacts.includes(imageUrl);
  if (image && run.tasks.length === 1) {
    if (run.status === "completed" && image.verdict?.accepted && image.outcome && !image.outcome.artifacts.length &&
        image.checkpoint?.calls.some(call => call.id.startsWith("package-quote-")))
      return {phase:"completed" as const, text:image.outcome.text};
    if (run.status === "completed" && verifiedImage)
      return {phase:"completed" as const, text:"Terminé de generar la imagen.\n\n![Imagen generada]("+imageUrl+")\n\n[Abrir imagen]("+imageUrl+")"};
    if (run.status === "failed" || run.status === "completed")
      return {phase:"failed" as const,text:"No pude confirmar la entrega de la imagen. Conservé el avance de este trabajo."};
    return;
  }
  const task = run.tasks.find(t => (t.id === "avatar" || t.id === "creative_video") && t.role === "animador");
  if (!task || !(run.tasks.length === 1 || (run.tasks.length === 2 && image && task.dependsOn.includes(image.id)))) return;
  const source = verifiedImage ? "\n\n[Ver imagen de referencia]("+imageUrl+")" : "";
  const calls = task.checkpoint?.calls ?? [];
  const received = calls.some(c => c.id === "result" && c.name === "mcp__higgsfield__job_status" && c.state === "completed");
  if (run.status === "failed") {
    return { phase: "failed" as const, text: (received ? receivedUnverified : unfinished) + source };
  }
  if (run.status !== "completed") return;
  const link = "/api/multi-agent/" + run.id + "/avatar.mp4";
  const verified = calls.some(c => c.id === "verify" && c.name === "avatar_verify_video" && c.state === "completed");
  if (received && verified && task.verdict?.accepted && task.outcome?.artifacts.includes(link))
    return { phase: "completed" as const, text: task.outcome.text + source };
  return { phase: "failed" as const, text: unconfirmed };
}

function failedDelivery(run: Workflow, previous?: string) {
  if (run.status !== "failed" && run.status !== "waiting") return;
  const failed = run.tasks.filter(task => task.status === "failed");
  if (run.status === "failed") {
    const notice = [MOTION_CREATIVE_UNAVAILABLE, ...creativeMediaNotices]
      .find(text => failed.some(task => task.reason === text));
    if (notice) return { phase: "failed" as const, text: notice };
  }
  const causes: string[] = [];
  for (const task of run.tasks) {
    if (task.status !== "failed" && task.status !== "waiting") continue;
    const stage = task.reason?.startsWith("Evaluación: ")
      ? `Evaluación de ${roleName(task.role)}` : roleName(task.role);
    const specific = supportNotices.find(notice => notice === task.reason);
    const cause = specific ?? knownFailureCause(task.reason);
    const uncertain = task.checkpoint?.calls.filter(call => call.state === "uncertain") ?? [];
    const lastCall = task.checkpoint?.calls.at(-1);
    const failedTool = task.status === "failed" && lastCall?.state === "completed"
      ? toolFailureCause(lastCall.result) : undefined;
    if (cause) causes.push(`- **${stage}.** ${cause}`);
    for (const call of uncertain) {
      const name = safeToolName(call.name);
      causes.push(`- **${stage}.** Quedó sin confirmar el resultado de ${name ? `\`${name}\`` : "una herramienta"}.`);
    }
    if (lastCall && failedTool) {
      const name = safeToolName(lastCall.name);
      causes.push(`- **${stage}${name ? ` · \`${name}\`` : ""}.** ${failedTool}`);
    }
    if (task.status === "failed" && !cause && !uncertain.length && !failedTool && !previous)
      causes.push(`- **${stage}.** No se obtuvo un resultado válido. El servicio no informó una causa específica.`);
  }
  if (failed.length === 1 && causes.length === 1) {
    const notice = supportNotices.find(text => failed[0]?.reason === text);
    if (notice) return { phase: "failed" as const, text: notice };
  }
  if (!causes.length) {
    if (run.status === "waiting") return;
    return { phase: "failed" as const, text: previous ??
      "El turno terminó con un fallo. No se registró una causa específica." };
  }
  const completed = run.tasks.filter(task => task.status === "completed").length;
  const blocked = run.tasks.filter(task => task.status === "pending" &&
    task.dependsOn.some(id => run.tasks.find(dependency => dependency.id === id)?.status !== "completed")).length;
  const progress = [
    completed && (completed === 1 ? "Se conservó 1 tarea completada." : `Se conservaron ${completed} tareas completadas.`),
    blocked && (blocked === 1 ? "1 tarea quedó pendiente por dependencias." : `${blocked} tareas quedaron pendientes por dependencias.`),
    run.status === "waiting" && "El flujo quedó en espera.",
  ].filter(Boolean).join(" ");
  const distinctCauses = [...new Set(causes)];
  const reported = distinctCauses.slice(0, 16);
  if (distinctCauses.length > reported.length)
    reported.push(`- El flujo registró ${distinctCauses.length - reported.length} causas adicionales.`);
  const text = [previous ?? "El turno terminó con fallos.", reported.join("\n"), progress]
    .filter(Boolean).join("\n\n");
  return { phase: "failed" as const, text };
}

/** Progress replies must not replay the plan and earlier evidence at every approval pause. */
export function workflowProgressResult(run: Workflow) {
  const terminal = ["completed", "failed", "cancelled"].includes(run.status);
  const visible = publicWorkflow(run);
  const media = avatarDelivery(run);
  const packaged = run.tasks.length === 1 && run.status === "completed" && run.tasks[0]?.creativeMedia &&
    run.tasks[0]?.verdict?.accepted && run.tasks[0]?.outcome;
  const delivery = failedDelivery(run, media?.phase === "failed" ? media.text : undefined) ?? media ??
    (packaged ? { phase: "completed" as const, text: packaged.text + packaged.artifacts
      .filter(path => /^https:\/\//.test(path) && !packaged.text.includes(path))
      .map(path => "\n\n[Abrir archivo](" + path + ")").join("") } : undefined);
  return {
    id: run.id,
    status: run.status,
    updatedAt: run.updatedAt,
    ...(delivery ? { delivery } : {}),
    tasks: visible.tasks.map((task) => ({
      id: task.id,
      role: task.role,
      model: task.executedModel,
      status: task.status,
      attempt: task.attempt,
      ...(task.consultation ? { consultation: task.consultation } : {}),
      ...(task.reason ? { reason: task.reason } : {}),
      ...(task.verdict
        ? {
            verdict: terminal
              ? task.verdict
              : { accepted: task.verdict.accepted },
          }
        : {}),
      ...(terminal && task.outcome && task.reason !== GEOSPATIAL_EVALUATION_UNAVAILABLE
        ? { outcome: task.outcome } : {}),
      ...(task.geospatialMaps?.length && task.reason !== GEOSPATIAL_EVALUATION_UNAVAILABLE
        ? { geospatialMaps: task.geospatialMaps }
        : {}),
      pendingAction: task.pendingAction ?? [],
      uncertainActions: task.uncertainActions ?? [],
    })),
    ...(!terminal
      ? {
          resultsDeferred:
            "Completed results remain saved. They are returned when this workflow finishes; get_multi_agent_workflow reads the full evidence if needed now. Perform pendingAction with its exact workflow/task/call IDs before resuming. Never repeat completed effects.",
        }
      : {}),
  };
}
