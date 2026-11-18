import { createHash } from "node:crypto";
import { z } from "zod";
import {
  isOfficialPageUrl,
  type ResearchEvidence,
  researchEvidenceSchema,
} from "../research-evidence";
import {
  type TaskState,
  taskIn,
  type Workflow,
  WorkflowUnavailable,
} from "./contracts";
import {
  type ClaimFinding,
  type PendingClaim,
  type PendingClaimEvaluator,
  pendingClaimSchema,
  validateClaimFindings,
} from "./pending-claims";
import type { Scope, WorkflowStore } from "./store";

const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const confirmedReference = z.strictObject({
  workflowId: z.uuid(),
  taskId: z.string().min(1).max(40),
  callId: z.string().min(1).max(180),
  sha256: digestSchema,
});
const seedSchema = z.discriminatedUnion("status", [
  pendingClaimSchema.extend({ status: z.literal("pending") }),
  pendingClaimSchema.extend({
    status: z.literal("confirmed"),
    reference: confirmedReference,
  }),
]);
export const pendingResearchManifestSchema = z
  .strictObject({
    requestKey: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/),
    expectedEvidenceDigest: digestSchema,
    claims: z.array(seedSchema).min(1).max(48),
    targetClaimIds: z
      .array(pendingClaimSchema.shape.id)
      .min(1)
      .max(48)
      .optional(),
    sourceUrls: z.array(z.url().refine(isOfficialPageUrl)).max(16).optional(),
    passageQueries: z
      .array(z.string().trim().min(1).max(160))
      .max(16)
      .optional(),
  })
  .refine(
    (m) => new Set(m.claims.map((c) => c.id)).size === m.claims.length,
    "Claim IDs must be unique.",
  )
  .refine(
    ({ claims, targetClaimIds }) => {
      if (!targetClaimIds) return true;
      const open = new Set(
        claims
          .filter((claim) => claim.status === "pending")
          .map((claim) => claim.id),
      );
      return (
        new Set(targetClaimIds).size === targetClaimIds.length &&
        targetClaimIds.every((id) => open.has(id))
      );
    },
    {
      message:
        "Select distinct claim IDs marked pending in the original manifest.",
      path: ["targetClaimIds"],
    },
  );

export type PendingResearchManifest = z.infer<
  typeof pendingResearchManifestSchema
>;
export type CollectPendingEvidence = (
  claims: readonly PendingClaim[],
  signal: AbortSignal,
) => Promise<ResearchEvidence>;
export type PendingResearchReview = {
  manifest: PendingResearchManifest;
  pendingClaimIds: string[];
  phase:
    | "collecting"
    | "collection_interrupted"
    | "evidence_saved"
    | "completed";
  createdAt: string;
  completedAt?: string;
  evidence?: ResearchEvidence;
  findings?: ClaimFinding[];
};

/** Separate from the historical checkpoint. It cannot run a domain tool or advance dependent tasks. */
export async function runPendingResearchReview(
  store: WorkflowStore,
  scope: Scope,
  id: string,
  taskId: string,
  input: PendingResearchManifest,
  collect: CollectPendingEvidence,
  evaluate: PendingClaimEvaluator,
  baseline: (run: Workflow, task: TaskState) => string,
  lease: string,
  signal: AbortSignal,
): Promise<Workflow> {
  const manifest = pendingResearchManifestSchema.parse(input);
  const key = manifest.requestKey;
  function checkedTask(run: Workflow) {
    const task = taskIn(run, taskId);
    if (
      run.status !== "failed" ||
      task.role !== "researcher" ||
      task.status !== "failed" ||
      task.dependsOn.length ||
      task.verdict?.accepted !== false ||
      !task.outcome ||
      !task.checkpoint?.calls.length ||
      task.checkpoint.calls.some(
        (c) => c.state !== "completed" || c.result === undefined,
      ) ||
      run.tasks.some(
        (t) => t.status === "running" || t.status === "reviewing",
      ) ||
      baseline(run, task) !== manifest.expectedEvidenceDigest
    )
      throw new WorkflowUnavailable(
        "A settled, rejected research task with matching saved evidence is required.",
      );
    return task;
  }
  // PostgreSQL jsonb may reorder object keys. Schema parsing restores a common representation.
  const reviewFor = (task: TaskState) =>
    task.pendingResearchReviews?.find((r) => r.manifest.requestKey === key);
  function currentReview(run: Workflow) {
    const review = reviewFor(checkedTask(run));
    if (
      !review ||
      JSON.stringify(pendingResearchManifestSchema.parse(review.manifest)) !==
        JSON.stringify(manifest)
    )
      throw new WorkflowUnavailable(
        "The stored review does not match this request.",
      );
    return review;
  }
  const update = (change: (doc: Workflow) => void) => {
    signal.throwIfAborted();
    return store.update(scope, id, change, lease);
  };

  const initial = await store.get(scope, id);
  const task = checkedTask(initial);
  const first = task.pendingResearchReviews?.[0];
  if (
    first &&
    JSON.stringify(
      pendingResearchManifestSchema.parse(first.manifest).claims,
    ) !== JSON.stringify(manifest.claims)
  )
    throw new WorkflowUnavailable(
      "The original claims and historical references cannot be replaced.",
    );
  const existing = reviewFor(task);
  if (existing) {
    currentReview(initial);
    if (existing.phase === "completed") return initial;
    if (existing.phase !== "evidence_saved")
      throw new WorkflowUnavailable(
        "Research collection may already have run. A new authorized request key is required to collect again.",
      );
  } else {
    if (task.pendingResearchReviews?.some((r) => r.phase === "evidence_saved"))
      throw new WorkflowUnavailable(
        "Resume the review with saved evidence before starting a new collection.",
      );
    if (!first && task.verdict?.pendingClaims) {
      const expected = new Map(
        task.verdict.pendingClaims.map((c) => [c.id, c]),
      );
      const requested = manifest.claims.filter((c) => c.status === "pending");
      if (
        expected.size !== requested.length ||
        requested.some((c) => {
          const original = expected.get(c.id);
          return (
            !original ||
            original.statement !== c.statement ||
            original.requiresOriginalTrace !== c.requiresOriginalTrace
          );
        })
      )
        throw new WorkflowUnavailable(
          "This review must preserve the pending claims identified by the original evaluator.",
        );
    }
    const referenceRuns = new Map([[id, initial]]);
    for (const claim of manifest.claims) {
      if (claim.status !== "confirmed") continue;
      const {
        workflowId,
        taskId: sourceTaskId,
        callId,
        sha256,
      } = claim.reference;
      const source =
        referenceRuns.get(workflowId) ?? (await store.get(scope, workflowId));
      referenceRuns.set(workflowId, source);
      const receipts = taskIn(source, sourceTaskId).checkpoint?.calls.filter(
        (c) => c.id === callId,
      );
      const observed = receipts?.length === 1 ? receipts[0] : undefined;
      if (
        observed?.state !== "completed" ||
        observed.result === undefined ||
        createHash("sha256").update(observed.result).digest("hex") !== sha256
      )
        throw new WorkflowUnavailable(
          "The historical receipt used to preserve a confirmed claim could not be verified.",
        );
    }
  }

  const resolved = new Set(
    task.pendingResearchReviews?.flatMap((review) =>
      review.phase === "completed"
        ? (review.findings ?? [])
            .filter((f) => f.status !== "pending")
            .map((f) => f.id)
        : [],
    ),
  );
  const targets = manifest.targetClaimIds && new Set(manifest.targetClaimIds);
  const pending = manifest.claims
    .filter(
      (c) =>
        c.status === "pending" &&
        !resolved.has(c.id) &&
        (!targets || targets.has(c.id)),
    )
    .map(
      ({ id, statement, requiresOriginalTrace }): PendingClaim => ({
        id,
        statement,
        ...(requiresOriginalTrace ? { requiresOriginalTrace } : {}),
      }),
    );
  const pendingClaimIds = pending.map((c) => c.id);
  let evidence = existing?.evidence;
  if (!existing) {
    const now = new Date().toISOString();
    const prepared = await update((doc) => {
      const t = checkedTask(doc);
      t.pendingResearchReviews ??= [];
      t.pendingResearchReviews.push({
        manifest,
        pendingClaimIds,
        createdAt: now,
        phase: pending.length ? "collecting" : "completed",
        ...(pending.length ? {} : { completedAt: now, findings: [] }),
      });
      doc.events.push({
        at: now,
        taskId,
        type: "research.claims.opened",
        detail: key,
      });
    });
    if (prepared.status === "cancelled" || !pending.length) return prepared;
    signal.throwIfAborted();
    try {
      const searchable = pending.filter((c) => !c.requiresOriginalTrace);
      evidence = searchable.length
        ? researchEvidenceSchema.parse(
            await collect(structuredClone(searchable), signal),
          )
        : { version: 1, queries: [], grounding: [], supports: [], pages: [] };
      const recorded = await update((doc) => {
        const review = currentReview(doc);
        review.evidence = evidence;
        review.phase = "evidence_saved";
        doc.events.push({
          at: new Date().toISOString(),
          taskId,
          type: "research.claims.evidence_saved",
          detail: key,
        });
      });
      if (recorded.status === "cancelled") return recorded;
      // Evaluate exactly the serialized evidence, including after a restart.
      evidence = currentReview(recorded).evidence;
    } catch (error) {
      if (!signal.aborted)
        await update((doc) => {
          const review = currentReview(doc);
          if (review.phase === "collecting")
            review.phase = "collection_interrupted";
        });
      throw error;
    }
  } else if (
    JSON.stringify(existing.pendingClaimIds) !== JSON.stringify(pendingClaimIds)
  ) {
    throw new WorkflowUnavailable(
      "The pending claim selection changed after evidence collection.",
    );
  }
  if (!evidence)
    throw new WorkflowUnavailable(
      "The saved official evidence is unavailable.",
    );
  signal.throwIfAborted();
  const result = await evaluate(
    structuredClone(pending),
    structuredClone(evidence),
    signal,
  );
  const findings = validateClaimFindings(pending, evidence, result);
  return update((doc) => {
    const review = currentReview(doc);
    if (review.phase !== "evidence_saved")
      throw new WorkflowUnavailable("Unsettled research evidence.");
    review.phase = "completed";
    review.findings = findings;
    review.completedAt = new Date().toISOString();
    doc.events.push({
      at: review.completedAt,
      taskId,
      type: "research.claims.reviewed",
      detail: key,
    });
  });
}
