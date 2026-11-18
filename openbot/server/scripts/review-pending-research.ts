import { z } from "zod";
import { loadConfig } from "../src/config";
import { createDatabase } from "../src/db/client";
import { taskIn } from "../src/openduet/multiagent/contracts";
import { createWorkflowEngine } from "../src/openduet/multiagent/engine";
import { createModelCall } from "../src/openduet/multiagent/models";
import { createPendingClaimEvaluator } from "../src/openduet/multiagent/pending-claims";
import { pendingResearchManifestSchema } from "../src/openduet/multiagent/pending-research-review";
import { collectPendingOfficialEvidence } from "../src/openduet/multiagent/pending-research-sources";
import { createWorkflowStore } from "../src/openduet/multiagent/store";
import { specialistConfig } from "../src/openduet/specialists";
import {
  checkEvaluatorPermission,
  localReviewScope,
} from "./local-review-access";

const [workflowId, taskId, inputPath] = z
  .tuple([z.uuid(), z.string().min(1).max(40), z.string().min(1)])
  .parse(process.argv.slice(2));
const input = pendingResearchManifestSchema.parse(
  await Bun.file(inputPath).json(),
);
const scope = await localReviewScope(workflowId);
await checkEvaluatorPermission();
const config = specialistConfig(process.env);
if (!config) throw new Error("The configured evaluator is unavailable.");
const db = createDatabase(loadConfig().databaseUrl);
try {
  const store = createWorkflowStore(db);
  const snapshot = taskIn(await store.get(scope, workflowId), taskId);
  const call = createModelCall(config.key);
  let modelCalls = 0;
  let collectionRuns = 0;
  const evaluate = createPendingClaimEvaluator(
    async (...args) => {
      await checkEvaluatorPermission();
      modelCalls++;
      return call(...args);
    },
    scope.ownerId,
    scope.botId,
  );
  const run = await createWorkflowEngine(store).reviewPendingResearchClaims(
    scope,
    workflowId,
    taskId,
    input,
    async (claims, signal) => {
      await checkEvaluatorPermission();
      collectionRuns++;
      return collectPendingOfficialEvidence(
        snapshot,
        input.sourceUrls ?? [],
        claims,
        signal,
        input.passageQueries,
      );
    },
    evaluate,
  );
  const review = taskIn(run, taskId).pendingResearchReviews?.find(
    (r) => r.manifest.requestKey === input.requestKey,
  );
  if (review?.phase !== "completed")
    throw new Error("The pending-claim review did not complete.");
  console.log(
    JSON.stringify({
      workflowId,
      taskId,
      requestKey: input.requestKey,
      phase: review.phase,
      pendingClaimIds: review.pendingClaimIds,
      modelCalls,
      collectionRuns,
      pages: review.evidence?.pages.map((p) => ({
        url: p.directUrl ?? p.requestedUrl,
        status: p.status,
        reason: p.reason,
        passages: p.passages.length,
        requests: p.requests?.length,
      })),
      findings: review.findings,
    }),
  );
} finally {
  await db.$client.close();
}
