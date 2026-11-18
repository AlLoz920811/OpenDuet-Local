// Explicit operator maintenance: no runner, connector invocation or replay is constructed.
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { z } from "zod";
import { loadConfig } from "../src/config";
import { createDatabase } from "../src/db/client";
import { agentModels } from "../src/openduet/multiagent/contracts";
import { observedDriveCommentFormat } from "../src/openduet/multiagent/drive-comment-format";
import { createWorkflowEngine } from "../src/openduet/multiagent/engine";
import { createModelCall } from "../src/openduet/multiagent/models";
import { createEvaluator } from "../src/openduet/multiagent/runners";
import { createWorkflowStore } from "../src/openduet/multiagent/store";
import { specialistConfig } from "../src/openduet/specialists";

const input = z
  .strictObject({
    workflowId: z.string().uuid(),
    taskId: z.string().min(1).max(40),
    reason: z.string().trim().min(1).max(1000),
  })
  .parse({
    workflowId: process.argv[2],
    taskId: process.argv[3],
    reason: process.argv[4],
  });
async function get(path: string) {
  const response = await fetch(`http://127.0.0.1:3001${path}`, {
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok)
    throw new Error(`Operator preflight failed (${response.status}).`);
  return response.json();
}
const visible = await get(`/api/multi-agent/${input.workflowId}`);
const admin = await get("/api/admin/enterprise");
const permissions = await get("/api/admin/enterprise/me");
if (!permissions.enforced || !permissions.capabilities?.useBots)
  throw new Error("The current user's model capability is not enabled.");
const allowlist = admin.settings?.modelAllowlist;
if (
  allowlist?.enabled &&
  !allowlist.models?.includes(`openai/${agentModels.evaluator.model}`)
)
  throw new Error("The evaluator model is not allowed.");
const usage = await get("/api/model-usage");
if (
  usage.usage.sources.some(
    (source: {
      models: {
        queued: number;
        requests: number;
        reportedResponses: number;
        unreportedResponses: number;
      }[];
    }) =>
      source.models.some(
        (m) =>
          m.queued > 0 ||
          m.requests > m.reportedResponses + (m.unreportedResponses ?? 0),
      ),
  )
)
  throw new Error("Wait for active model work before operator reevaluation.");
const specialists = specialistConfig(process.env);
if (!specialists) throw new Error("The configured evaluator is unavailable.");
const database = createDatabase(loadConfig().databaseUrl);
const scope = {
  ownerId: visible.ownerId,
  botId: visible.botId,
  threadId: visible.threadId,
};
const store = createWorkflowStore(database);
const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const approvals = async () => {
  const data = await get("/api/approvals");
  return data.requests.filter(
    (a: { action: { threadId: string } }) =>
      a.action.threadId === scope.threadId,
  );
};
try {
  const before = await store.get(scope, input.workflowId);
  const original = before.tasks.find((t) => t.id === input.taskId);
  if (!original) throw new Error("Task not found.");
  const proof = observedDriveCommentFormat(original);
  if (!proof)
    throw new Error(
      "Complete exact-format comment evidence is required; no reevaluation performed.",
    );
  const beforeApprovals = await approvals();
  const directory = new URL(
    "../../output/office-connections/google-chat-20261111/",
    import.meta.url,
  );
  await mkdir(directory, { recursive: true });
  const stamp = new Date().toISOString().replaceAll(":", "-");
  const prefix = `comment-reevaluation-${input.workflowId}-${stamp}`;
  await writeFile(
    new URL(`${prefix}-before.json`, directory),
    JSON.stringify(before, null, 2),
    { flag: "wx" },
  );
  const call = createModelCall(specialists.key);
  let modelCalls = 0;
  const evaluate = createEvaluator(
    async (...args) => {
      modelCalls++;
      return call(...args);
    },
    scope.ownerId,
    scope.botId,
  );
  const after = await createWorkflowEngine(store).reevaluateDriveComment(
    scope,
    input.workflowId,
    input.taskId,
    evaluate,
    input.reason,
  );
  const current = after.tasks.find((t) => t.id === input.taskId);
  if (!current) throw new Error("Reevaluated task is missing.");
  const checks = {
    sameWorkflow:
      before.id === after.id && before.sourceRunId === after.sourceRunId,
    checkpointUnchanged: hash(original.checkpoint) === hash(current.checkpoint),
    outcomeUnchanged: hash(original.outcome) === hash(current.outcome),
    criteriaUnchanged:
      hash([original.objective, original.acceptance]) ===
      hash([current.objective, current.acceptance]),
    attemptUnchanged: original.attempt === current.attempt,
    approvalsUnchanged: hash(beforeApprovals) === hash(await approvals()),
    otherTasksUnchanged:
      hash(before.tasks.filter((t) => t.id !== input.taskId)) ===
      hash(after.tasks.filter((t) => t.id !== input.taskId)),
    formatProofUnchanged:
      hash(proof) === hash(observedDriveCommentFormat(current)),
  };
  const evidence = {
    verifiedAt: new Date().toISOString(),
    workflow: after,
    modelCalls,
    checks,
    proof,
    checkpointHash: hash(current.checkpoint),
    result: current.verdict,
  };
  const path = new URL(`${prefix}-result.json`, directory);
  await writeFile(path, JSON.stringify(evidence, null, 2), { flag: "wx" });
  console.log(
    JSON.stringify(
      {
        status: after.status,
        verdict: current.verdict,
        modelCalls,
        checks,
        commentId: proof.commentId,
        evidence: path.pathname,
      },
      null,
      2,
    ),
  );
  if (Object.values(checks).some((ok) => !ok) || after.status !== "completed")
    process.exitCode = 1;
} finally {
  await database.$client.close();
}
