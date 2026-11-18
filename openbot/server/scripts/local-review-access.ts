import { z } from "zod";
import { agentModels } from "../src/openduet/multiagent/contracts";

async function localGet(path: string) {
  const response = await fetch(`http://127.0.0.1:3001${path}`, {
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok)
    throw new Error(`Operator preflight failed (${response.status}).`);
  return response.json();
}

export async function localReviewScope(workflowId: string) {
  return z
    .object({
      id: z.literal(workflowId),
      ownerId: z.string().min(1),
      botId: z.string().min(1),
      threadId: z.string().min(1),
    })
    .parse(await localGet(`/api/multi-agent/${workflowId}`));
}

export async function checkEvaluatorPermission() {
  const [actor, admin] = await Promise.all([
    localGet("/api/admin/enterprise/me"),
    localGet("/api/admin/enterprise"),
  ]);
  const allowlist = z
    .object({ enabled: z.boolean(), models: z.array(z.string()) })
    .parse(admin.settings?.modelAllowlist);
  if (
    actor.enforced !== true ||
    actor.capabilities?.useBots !== true ||
    (allowlist.enabled &&
      !allowlist.models.includes(`openai/${agentModels.evaluator.model}`))
  )
    throw new Error("The evaluator is not authorized for this operator.");
}
