import { receiptAssets } from "@openbot/shared/creative-media";
import type { HeadlessTool } from "@openbot/toolkit/headless-tools";
import { ApprovalRefusedError } from "../../approvals/types";
import { PERSON_INITIATOR } from "../../audit";
import { narrationOrder, narrationPrice, narrationRef } from "../../plugins/higgsfield-creative";
import type { PluginStore } from "../../plugins/store";
import { chargeRefMatches, quoteParams } from "./avatar-plan";
import type { TaskState, Workflow } from "./contracts";
import type { Scope } from "./store";

export const narrationTool = "mcp__higgsfield__generate_audio";

export function isInfluencerReel(text: string) {
  return /\breel\b/i.test(text) && /\b(?:influencer|liza)\b/i.test(text);
}

export function reelNarrationOrder(args: Record<string, unknown>) {
  const order = narrationOrder(args);
  if (order || Object.keys(args).length !== 1) return order;
  const params = quoteParams(args.params);
  if (!params || params.get_cost !== true || params.voice_type !== "preset" ||
      typeof params.voice_id !== "string" || typeof params.prompt !== "string" ||
      Object.keys(params).some(key => ![
        "model", "prompt", "voice_type", "voice_id", "stability", "similarity_boost", "batch_size", "get_cost",
      ].includes(key))) return;
  const { voice_type, voice_id, ...settings } = params;
  return narrationOrder({ params: {
    stability: 0.5, similarity_boost: 0.75, batch_size: 1, ...settings,
    dialogue: [{ text: params.prompt, voice_type, voice_id }],
  } });
}

export function prepareRejectedReelNarration(run: Workflow, credits: number): boolean {
  if (run.status !== "waiting" || !isInfluencerReel(run.objective)) return false;
  const task = run.tasks.find(task => task.role === "animador" && task.status === "waiting");
  const checkpoint = task?.checkpoint;
  const rejected = checkpoint?.calls.at(-1);
  if (!checkpoint || !rejected || rejected.name !== narrationTool || rejected.state !== "completed" ||
      rejected.id.startsWith("narration-repair-") || checkpoint.calls.some(call => call.state !== "completed")) return false;
  const calls = checkpoint.calls.filter(call => call.name === narrationTool);
  const quote = calls.findLast(call => reelNarrationOrder(call.args) && call.result && narrationPrice(call.result));
  const price = quote?.result && narrationPrice(quote.result);
  if (!price || price.credits !== credits || !chargeRefMatches(rejected.args.params,price.ref) ||
      calls.some(call => receiptAssets(call.result).some(asset => asset.id))) return false;
  // Only this explicit pre-submit schema rejection proves there was no vendor job.
  let rejection: { ok?: unknown; error?: unknown };
  try { rejection = JSON.parse(rejected.result ?? "null"); } catch { return false; }
  if (rejection?.ok !== false || rejection.error !==
      "Input validation error: Invalid arguments for tool generate_audio: params: prompt: Invalid input: expected string, received undefined")
    return false;
  const id = "narration-repair-" + rejected.id;
  checkpoint.calls.push({ id, name: narrationTool, args: { params: { ref: price.ref } }, state: "waiting" });
  checkpoint.input.push({
    type: "function_call", call_id: id, name: narrationTool, arguments: JSON.stringify({params:{ref:price.ref}}),
  });
  return true;
}

export function pricedReelNarrationTool(
  base: HeadlessTool,
  plugins: Pick<PluginStore, "callTool">,
  scope: Scope,
  workflowId: string,
  task: TaskState,
  nested: boolean,
): HeadlessTool {
  return {
    ...base,
    definition: {
      ...base.definition,
      description: base.definition.description +
        " For this reel, first request a read-only quote for one Eleven v4 narration with params.get_cost=true. " +
        "For the paid step, pass only params.ref from that saved quote. Ask for the exact price approval once. " +
        "Preserve the accepted job ID and poll it instead of submitting another narration.",
    },
    async execute(input) {
      const args = input as Record<string, unknown>;
      const request = {
        ref: narrationRef, botId: scope.botId, actorId: scope.ownerId,
        mediaThreadId: scope.threadId, narrationWorkflowId: workflowId, initiator: PERSON_INITIATOR,
      };
      const order = reelNarrationOrder(args);
      if (order) {
        const result = await plugins.callTool({ ...request, args: { params: JSON.stringify(order) } });
        return result.isError ? JSON.stringify({ ok: false, error: result.text }) : result.text;
      }
      if (quoteParams(args.params)?.get_cost === true)
        return JSON.stringify({ ok: false, error: "La cotización requiere una sola voz predefinida y el texto exacto del guion." });
      if (nested) throw new ApprovalRefusedError("La locución requiere aprobar el importe de la cotización del guion.");
      const history = task.checkpoint?.calls ?? [];
      const quote = history.findLast(call =>
        call.name === narrationTool && call.state === "completed" && reelNarrationOrder(call.args) !== undefined,
      );
      const savedOrder = quote && reelNarrationOrder(quote.args);
      const price = quote?.result && narrationPrice(quote.result);
      if (!savedOrder || !price || Object.keys(args).length !== 1 || !chargeRefMatches(args.params, price.ref))
        return JSON.stringify({ ok: false, error: "Falta una cotización guardada que coincida con la locución." });
      const accepted = history.find(call =>
        call.name === narrationTool && call.state === "completed" &&
        !reelNarrationOrder(call.args) && receiptAssets(call.result).some(asset => asset.id),
      );
      if (accepted?.result) return accepted.result;
      const result = await plugins.callTool({
        ...request,
        args: { params: JSON.stringify({ ref: price.ref }) },
        narrationCharge: { ...price, order: savedOrder },
      });
      return result.isError ? JSON.stringify({ ok: false, error: result.text }) : result.text;
    },
  };
}
