import { receiptAssets } from "@openbot/shared/creative-media";
import type { Outcome, TaskState, Verdict, Workflow } from "./contracts";
import { creativeImageDigest, quotedCreativeImage } from "./creative-image-order";
import { creativeImageAttachmentId, creativeImageAttachmentUrl } from "./creative-image-storage";
import { creativePlanDigest } from "./creative-permission";
import { portraitQuote, portraitTool, portraitStatus } from "./portrait-plan";
import { receiptObject } from "./receipt";

/** A saved PNG receipt only proves delivery for the paid job, order and chat that produced it. */
export function savedCreativeImage(task: TaskState, attachmentId: string) {
  const calls = task.checkpoint?.calls;
  if (calls?.length !== 4 || calls.some(call => call.state !== "completed")) return;
  const [quote, submit, result, attachment] = calls;
  if (quote?.id !== "quote" || quote.name !== portraitTool || !quote.result ||
      submit?.id !== "submit" || submit.name !== portraitTool || !submit.resumedFromApprovalWait || !submit.result ||
      result?.id !== "result" || result.name !== portraitStatus ||
      attachment?.id !== "attachment" || attachment.name !== "save_generated_image") return;
  const order = quotedCreativeImage(quote.args.params);
  if (!order || creativeImageDigest(order) !== creativeImageDigest(submit.args.params)) return;
  portraitQuote(quote.result, order.model);
  const jobs = receiptAssets(submit.result);
  const job = jobs[0];
  const image = receiptObject(result);
  const saved = receiptObject(attachment);
  if (jobs.length !== 1 || !job?.id || job.failed || result.args.jobId !== job.id ||
      image?.job_id !== job.id || image.status !== "completed" || attachment.args.jobId !== job.id ||
      saved?.attachmentId !== attachmentId || typeof saved.sha256 !== "string" ||
      !/^[0-9a-f]{64}$/.test(saved.sha256)) return;
  const { width, height } = saved;
  if (typeof width !== "number" || !Number.isSafeInteger(width) || width < 1 ||
      typeof height !== "number" || !Number.isSafeInteger(height) || height < 1) return;
  return { width, height, order };
}

/** Standalone image creation can acknowledge a decoded PNG without a round trip to a text model. */
export function creativeImageDeliveryCheck(run: Workflow, task: TaskState, outcome: Outcome): Verdict | undefined {
  if (run.tasks.length !== 1 || task.id !== "creative_image" || task.role !== "artista" ||
      task.objective !== run.objective || task.dependsOn.length || task.checks?.length ||
      !run.creativeRequest?.messageId || run.creativeRequest.planDigest !== creativePlanDigest(run)) return;
  // A person asking for an inspection is requesting more than technical delivery.
  if (/\b(?:verific\w*|comprueb\w*|revis\w*|eval[uú]\w*|inspeccion\w*|audit\w*|check|inspect|review|verify)\b/iu.test(task.objective)) return;
  if (task.checkpoint?.calls.some(call => call.id.startsWith("package-quote-"))) return;
  const id = creativeImageAttachmentId(run, run.id);
  const failure = { accepted: false, feedback: "No pude comprobar el archivo de esta generación y su formato solicitado." };
  if (outcome.artifacts.length !== 1 || outcome.artifacts[0] !== creativeImageAttachmentUrl(id)) return failure;
  try {
    const saved = savedCreativeImage(task, id);
    if (!saved || saved.order.prompt !== task.objective) return failure;
    const { width, height, order } = saved;
    if (order.size && order.size !== width + "x" + height) return failure;
    if (order.aspect_ratio) {
      const [x, y] = order.aspect_ratio.split(":").map(Number);
      // Providers round non-square dimensions to a codec block.
      if (Math.abs(width / height / (x! / y!) - 1) > 0.01 || (x === y && width !== height)) return failure;
    }
    return { accepted: true, feedback: `Comprobé el envío único y el archivo PNG de ${width} × ${height} píxeles.` };
  } catch {
    return failure;
  }
}
