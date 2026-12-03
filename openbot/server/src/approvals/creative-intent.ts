import { AsyncLocalStorage } from "node:async_hooks";

/** Only the workflow runner can issue this context, after claiming a single journal entry. */
export type CreativeDispatch = {
  actorId: string;
  botId: string;
  threadId: string;
  toolRef: string;
  operation: {attachmentId:string} | {ref:string;credits:number};
  automatic: boolean;
};
export const creativeDispatch = new AsyncLocalStorage<CreativeDispatch>();
export class CreativePolicyRequiresDecision extends Error {}

export function matchesCreativeDispatch(input: {
  actorId:string; botId:string; ref:string; threadId?:string;
  animatorImage?: {attachmentId:string;threadId:string};
  avatarCharge?: {ref:string;credits:number};
}) {
  const grant=creativeDispatch.getStore();
  if (!grant || grant.actorId!==input.actorId || grant.botId!==input.botId || grant.toolRef!==input.ref ||
      grant.threadId!==input.threadId) return false;
  if ("attachmentId" in grant.operation)
    return input.animatorImage?.threadId===grant.threadId && input.animatorImage.attachmentId===grant.operation.attachmentId;
  return input.avatarCharge?.ref===grant.operation.ref && input.avatarCharge.credits===grant.operation.credits;
}
