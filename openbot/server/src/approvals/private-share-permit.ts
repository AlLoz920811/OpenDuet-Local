import type { ApprovalRecord } from "./types";

export const PRIVATE_SHARE_TOOL_REF = "openbot/share_private_information";
export const PRIVATE_SHARE_EFFECT = "share_private";

/** Finishing the permission's conversation does not mean its eventual send has occurred. */
export function unspentCompletedShare(record: ApprovalRecord) {
  return (
    record.status === "completed" &&
    record.action.toolRef === PRIVATE_SHARE_TOOL_REF &&
    record.action.effect === PRIVATE_SHARE_EFFECT &&
    (record.decision === "allow_once" || record.decision === "allow_always") &&
    record.consumedAt === null &&
    !record.result?.error
  );
}
