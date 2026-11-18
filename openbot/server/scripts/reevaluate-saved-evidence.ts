// Local operator entry point. Only the evaluator can run against the scoped checkpoint.
import { z } from "zod";
import { loadConfig } from "../src/config";
import { createDatabase } from "../src/db/client";
import { taskIn } from "../src/openduet/multiagent/contracts";
import { createWorkflowEngine } from "../src/openduet/multiagent/engine";
import { createModelCall } from "../src/openduet/multiagent/models";
import { createEvaluator } from "../src/openduet/multiagent/runners";
import { createWorkflowStore } from "../src/openduet/multiagent/store";
import { specialistConfig } from "../src/openduet/specialists";
import {
  checkEvaluatorPermission,
  localReviewScope,
} from "./local-review-access";

const [workflowId, taskId, reason] = z
  .tuple([
    z.string().uuid(),
    z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/),
    z.string().trim().min(1).max(1000),
  ])
  .parse(process.argv.slice(2));

const scope = await localReviewScope(workflowId);
const config = specialistConfig(process.env);
if (!config) throw new Error("The configured evaluator is unavailable.");
await checkEvaluatorPermission();
const database = createDatabase(loadConfig().databaseUrl);
try {
  const store = createWorkflowStore(database);
  const call = createModelCall(config.key);
  let evaluatorTurns = 0;
  const evaluate = createEvaluator(
    async (...args) => {
      await checkEvaluatorPermission();
      evaluatorTurns++;
      return call(...args);
    },
    scope.ownerId,
    scope.botId,
  );
  const run = await createWorkflowEngine(store).reevaluateSavedEvidence(
    scope,
    workflowId,
    taskId,
    evaluate,
    reason,
  );
  const task = taskIn(run, taskId);
  console.log(
    JSON.stringify({
      workflowId,
      taskId,
      status: run.status,
      attempt: task.attempt,
      evaluatorTurns,
      savedReview: task.savedEvidenceReview?.version,
      verdict: task.verdict,
    }),
  );
} finally {
  await database.$client.close();
}
