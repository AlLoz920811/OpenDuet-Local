// Explicit operator maintenance: evaluate saved evidence without constructing any agent tools.
import { createHash } from "node:crypto";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { z } from "zod";
import { loadConfig } from "../src/config";
import { createDatabase } from "../src/db/client";
import { agentModels } from "../src/openduet/multiagent/contracts";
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
    watchFile: z.string().min(1).optional(),
  })
  .parse({
    workflowId: process.argv[2],
    taskId: process.argv[3],
    reason: process.argv[4],
    watchFile: process.argv[5],
  });
const api = "http://127.0.0.1:3001";
async function get(path: string) {
  const response = await fetch(`${api}${path}`, {
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok)
    throw new Error(`Operator preflight failed (${response.status}).`);
  return response.json();
}
// Use the live server's owner/admin/capability checks before accessing its database.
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
          m.requests > m.reportedResponses + m.unreportedResponses,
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
const fileState = async () => {
  if (!input.watchFile) return null;
  const file = await stat(input.watchFile);
  return { size: file.size, modifiedMs: file.mtimeMs };
};
const approvals = async () => {
  const data = await get("/api/approvals");
  return data.requests.filter(
    (a: { action: { threadId: string; scope: string } }) =>
      a.action.threadId === scope.threadId && a.action.scope === "excel-live",
  );
};
try {
  const before = await store.get(scope, input.workflowId);
  const original = before.tasks.find((t) => t.id === input.taskId);
  if (!original) throw new Error("Task not found.");
  const beforeFile = await fileState();
  const beforeApprovals = await approvals();
  const directory = new URL(
    "../../output/office-connections/",
    import.meta.url,
  );
  await mkdir(directory, { recursive: true });
  const stamp = new Date().toISOString().replaceAll(":", "-");
  await writeFile(
    new URL(`reevaluation-${input.workflowId}-${stamp}-before.json`, directory),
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
  const after = await createWorkflowEngine(store).reevaluateExcel(
    scope,
    input.workflowId,
    input.taskId,
    evaluate,
    input.reason,
  );
  const current = after.tasks.find((t) => t.id === input.taskId);
  if (!current) throw new Error("Reevaluated task is missing.");
  const afterFile = await fileState();
  const checks = {
    checkpointUnchanged: hash(original.checkpoint) === hash(current.checkpoint),
    outcomeUnchanged: hash(original.outcome) === hash(current.outcome),
    attemptUnchanged: original.attempt === current.attempt,
    approvalsUnchanged: hash(beforeApprovals) === hash(await approvals()),
    watchedFileUnchanged: hash(beforeFile) === hash(afterFile),
  };
  const evidence = {
    verifiedAt: new Date().toISOString(),
    workflow: after,
    modelCalls,
    checks,
    checkpointHash: hash(current.checkpoint),
    beforeFile,
    afterFile,
    writeCalls: current.checkpoint?.calls.filter(
      (c) => c.name === "mcp__excel-live__write_range",
    ).length,
    saveCalls: current.checkpoint?.calls.filter(
      (c) => c.name === "mcp__excel-live__save_workbook",
    ).length,
  };
  const path = new URL(
    `reevaluation-${input.workflowId}-${stamp}-result.json`,
    directory,
  );
  await writeFile(path, JSON.stringify(evidence, null, 2), { flag: "wx" });
  console.log(
    JSON.stringify(
      {
        status: after.status,
        verdict: current.verdict,
        modelCalls,
        checks,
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
