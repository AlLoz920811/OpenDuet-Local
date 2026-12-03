import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { and, eq, sql } from "drizzle-orm";
import type { Database } from "../../db/client";
import { approvalRequests } from "../../db/schema";
import { isAvatarTask, missingAvatarModelRejection as missingModel, parseAvatarQuote, quoteParams, timelineQuoteOrder, videoTool } from "./avatar-plan";
import type { Workflow } from "./contracts";
import type { Scope, WorkflowStore } from "./store";

type Receipt = {
  id: string; status: string; decision: string | null;
  result: {content: string; error?: string} | null;
  args: unknown; charge: unknown;
};

function rejectedSubmit(run: Workflow) {
  if (run.status !== "waiting") return;
  const task = run.tasks.find(task => isAvatarTask(task) && task.status === "waiting");
  const calls = task?.checkpoint?.calls ?? [];
  const submit = calls.find(call => call.id === "submit" && call.name === videoTool);
  if (!submit || submit.rejectedApprovalId || (submit.state !== "uncertain" &&
    !(submit.state === "completed" && submit.result === missingModel))) return;
  if (submit.result && submit.result !== missingModel) return;
  if (calls.some(call => call.id === "submit-corrected" || call.id === "result" || call.id === "verify")) return;
  const quote = calls.find(call => call.id === "quote" && call.name === videoTool && call.state === "completed");
  if (!quote) return;
  try {
    const charge = {...parseAvatarQuote(quote.result ?? "", 10), order: timelineQuoteOrder(quote.args.params)};
    if (!isDeepStrictEqual(quoteParams(submit.args.params), {ref:charge.ref})) return;
    return { submit, charge, calls };
  } catch { return; }
}

// Only a durable, scoped gateway receipt can resolve this old uncertain action.
// Recovery schedules an approval; it never invokes the vendor or reuses consent.
export function reopenRejectedAvatar(run: Workflow, receipts: Receipt[]): boolean {
  const pending = rejectedSubmit(run);
  if (!pending || receipts.length !== 1) return false;
  const receipt = receipts[0]!;
  if (!["consumed", "completed"].includes(receipt.status) || receipt.decision !== "allow_once" ||
      receipt.result?.error !== missingModel || receipt.result.content !== missingModel ||
      !isDeepStrictEqual(pending.charge, receipt.charge)) return false;
  const params = quoteParams(receipt.args);
  if (!isDeepStrictEqual(quoteParams(params?.params), {ref: pending.charge.ref})) return false;
  pending.submit.state = "completed";
  pending.submit.rejectedApprovalId = receipt.id;
  pending.submit.result = missingModel;
  pending.calls.push({
    id: "submit-corrected", name: videoTool, state: "waiting", args: structuredClone(pending.submit.args),
  });
  run.events.push({
    at: new Date().toISOString(), type: "action.pre_dispatch_rejection", taskId: "avatar",
    detail: "El proveedor rechazó los parámetros antes de crear el video. Se requiere revisar el envío corregido.",
  });
  return true;
}

export async function reconcileAvatarSubmission(db: Database, store: WorkflowStore, scope: Scope, id: string) {
  if (!rejectedSubmit(await store.get(scope, id))) return;
  const lease = randomUUID();
  if (!await store.acquire(scope, id, lease)) return;
  try {
    const action = approvalRequests.action;
    // Include all statuses and outcomes so a second, contradictory receipt blocks recovery.
    const rows = await db.select({
      id: approvalRequests.id, status: approvalRequests.status, decision: approvalRequests.decision,
      result: approvalRequests.result, args: sql`${action}->'args'`, charge: sql`${action}->'target'->'avatarCharge'`,
    }).from(approvalRequests).where(and(
      eq(approvalRequests.ownerUserId, scope.ownerId),
      sql`${action}->>'actorId' = ${scope.ownerId} and ${action}->>'botId' = ${scope.botId} and ${action}->>'threadId' = ${scope.threadId}`,
      sql`${action}->>'toolRef' = 'higgsfield/generate_video' and ${action}->>'requesterRole' = 'animador'`,
      sql`${action}->'continuation'->>'toolName' = 'perform_workflow_action'`,
      sql`${action}->'continuation'->'args'->>'workflowId' = ${id}`,
      sql`${action}->'continuation'->'args'->>'taskId' = 'avatar' and ${action}->'continuation'->'args'->>'callId' = 'submit'`,
    )).limit(2);
    if (rows.length === 1) await store.update(scope, id, run => { reopenRejectedAvatar(run, rows); }, lease);
  } finally { await store.release(scope, id, lease); }
}
