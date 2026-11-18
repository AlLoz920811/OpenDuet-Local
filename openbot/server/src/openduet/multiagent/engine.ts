import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { agentExecutionSignal } from "@openbot/shared/agent-execution";
import { ModelInputBudgetError } from "@openbot/shared/model-fetch";
import { checkAcceptance, checkedOutcome } from "./acceptance";
import { workflowCalendar } from "./calendar";
import { initialSpecialistCheckpoint } from "./checkpoint";
import {
  agentModels,
  type Checkpoint,
  computerRoles,
  type Outcome,
  type TaskState,
  taskIn,
  type Verdict,
  type Workflow,
  WorkflowUnavailable,
  WorkflowWaiting,
} from "./contracts";
import {
  type OperatorCorrection,
  RESUME_SCOPE,
  verifiedOperatorCorrections,
} from "./corrections";
import {
  type DriveCommentFormatAllowance,
  observedDriveCommentFormat,
} from "./drive-comment-format";
import { specialistStepBudget } from "./motion";
import type { PendingClaimEvaluator } from "./pending-claims";
import {
  type CollectPendingEvidence,
  type PendingResearchManifest,
  runPendingResearchReview,
} from "./pending-research-review";
import type { Scope, WorkflowStore } from "./store";

export type AgentInput = {
  calendar?: ReturnType<typeof workflowCalendar>;
  workflowId?: string;
  /** Authoritative plan scope; omitted only by legacy standalone runner callers. */
  workflowObjective?: string;
  /** Engine-attested retry guidance; never inferred from tool or specialist text. */
  operatorCorrections?: OperatorCorrection[];
  task: TaskState;
  dependencies: { id: string; outcome: Outcome }[];
  signal: AbortSignal;
  checkpoint: (state: Checkpoint) => Promise<void>;
};
export type Runner = (input: AgentInput) => Promise<Outcome>;
const savedEvidenceReviewVersion = "complete-receipts-v1";
export type EvaluationContext = {
  calendar?: ReturnType<typeof workflowCalendar>;
  workflowId?: string;
  workflowObjective?: string;
  stage?: "evaluating";
  savedEvidenceReviewVersion?: typeof savedEvidenceReviewVersion;
  /** Operator-authorized clarification; never inferred from specialist output. */
  preparationAllowance?: { tools: readonly ["load_tools"]; reason: string };
  /** Explicitly authorized comment-format clarification, backed by saved readbacks. */
  driveCommentFormatAllowance?: DriveCommentFormatAllowance;
  /** Engine-attested retry guidance; never inferred from tool or specialist text. */
  operatorCorrections?: OperatorCorrection[];
  completedDependencies: Pick<
    TaskState,
    "id" | "status" | "outcome" | "verdict"
  >[];
};
export type Evaluator = (
  task: TaskState,
  outcome: Outcome,
  signal: AbortSignal,
  context?: EvaluationContext,
) => Promise<Verdict>;
function savedEvidenceDigest(run: Workflow, task: TaskState): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        run.objective,
        run.createdAt,
        run.timeZone,
        task.role,
        task.objective,
        task.acceptance,
        task.checks,
        task.attempt,
        task.outcome,
        task.checkpoint,
        verifiedOperatorCorrections(run, task),
        task.dependsOn.map((id) => {
          const dependency = taskIn(run, id);
          return [
            id,
            dependency.status,
            dependency.outcome,
            dependency.verdict,
          ];
        }),
      ]),
    )
    .digest("hex");
}
export function pendingResearchBaseline(
  run: Workflow,
  task: TaskState,
): string {
  const evidenceDigest = savedEvidenceDigest(run, task);
  if (task.savedEvidenceReview) {
    if (task.savedEvidenceReview.evidenceDigest !== evidenceDigest)
      throw new WorkflowUnavailable(
        "The historical evidence has changed since its saved review.",
      );
    return evidenceDigest;
  }
  return createHash("sha256")
    .update(JSON.stringify([evidenceDigest, task.verdict]))
    .digest("hex");
}
export function validateFailedTaskRetry(run: Workflow, ids: readonly string[]) {
  if (run.status !== "failed")
    throw new WorkflowUnavailable(
      "Only a failed workflow admits an explicit failed-task retry.",
    );
  if (!ids.length || ids.length > 16 || new Set(ids).size !== ids.length)
    throw new WorkflowUnavailable(
      "Choose unique failed task IDs from this workflow.",
    );
  for (const id of ids) {
    const task = taskIn(run, id);
    if (task.status !== "failed")
      throw new WorkflowUnavailable(
        "Only failed tasks can be explicitly retried; completed tasks are immutable.",
      );
    if (
      task.outcome ||
      task.verdict ||
      task.checkpoint?.final ||
      (task.checkpoint?.steps ?? 0) >= specialistStepBudget(task.role)
    )
      throw new WorkflowUnavailable(
        "A finished, evaluated or step-exhausted task cannot be retried as a provider failure.",
      );
    if (
      task.checkpoint?.calls.some((call) =>
        ["waiting", "executing", "uncertain"].includes(call.state),
      )
    )
      throw new WorkflowUnavailable(
        "Resolve pending approval or uncertain actions before any retry; automatic replay is disabled.",
      );
  }
}
function validateResumeInstructions(
  run: Workflow,
  ids: readonly string[],
  instructions: string | undefined,
) {
  if (instructions === undefined) return;
  if (
    typeof instructions !== "string" ||
    !instructions.trim() ||
    instructions.trim().length > 4000 ||
    !ids.length
  )
    throw new WorkflowUnavailable(
      "Resume instructions require explicit failed task IDs and 1–4000 characters.",
    );
  if (ids.some((id) => taskIn(run, id).role === "researcher"))
    throw new WorkflowUnavailable(
      "The external researcher does not consume checkpoint resume instructions.",
    );
}
export function createWorkflowEngine(store: WorkflowStore) {
  const active = new Map<string, AbortController>();
  function keepLease(
    scope: Scope,
    id: string,
    lease: string,
    parent?: AbortSignal,
  ) {
    const controller = new AbortController();
    active.set(id, controller);
    const signal = agentExecutionSignal(
      8 * 60000,
      parent ? AbortSignal.any([controller.signal, parent]) : controller.signal,
    );
    const heartbeat = setInterval(() => {
      void store
        .renew(scope, id, lease)
        .then(async (owned) => {
          if (!owned || (await store.get(scope, id)).status === "cancelled")
            controller.abort();
        })
        .catch(() => controller.abort());
    }, 15000);
    return {
      signal,
      stop() {
        clearInterval(heartbeat);
        if (active.get(id) === controller) active.delete(id);
      },
    };
  }
  async function cancel(scope: Scope, id: string) {
    await store.get(scope, id);
    active.get(id)?.abort();
    return store.update(scope, id, (run) => {
      run.status = "cancelled";
      for (const task of run.tasks)
        if (task.status !== "completed") task.status = "cancelled";
    });
  }
  /** Evaluation-only maintenance: these entry points never receive a Runner or connector. */
  async function reevaluateExcel(
    scope: Scope,
    id: string,
    taskId: string,
    evaluate: Evaluator,
    reason: string,
    parent?: AbortSignal,
  ) {
    return reevaluateSaved(
      "excel-preparation",
      scope,
      id,
      taskId,
      evaluate,
      reason,
      parent,
    );
  }
  async function reevaluateDriveComment(
    scope: Scope,
    id: string,
    taskId: string,
    evaluate: Evaluator,
    reason: string,
    parent?: AbortSignal,
  ) {
    return reevaluateSaved(
      "google-drive-comment-v1",
      scope,
      id,
      taskId,
      evaluate,
      reason,
      parent,
    );
  }
  async function reevaluateSaved(
    kind:
      | "excel-preparation"
      | "google-drive-comment-v1"
      | typeof savedEvidenceReviewVersion,
    scope: Scope,
    id: string,
    taskId: string,
    evaluate: Evaluator,
    reason: string,
    parent?: AbortSignal,
  ) {
    if (!reason.trim() || reason.length > 1000)
      throw new WorkflowUnavailable(
        "A bounded, explicit authorization reason is required.",
      );
    const initial = await store.get(scope, id);
    const alreadyReviewed = (run: Workflow) => {
      const task = taskIn(run, taskId);
      if (kind === savedEvidenceReviewVersion)
        return (
          run.status !== "cancelled" &&
          (task.status === "completed" || task.status === "failed") &&
          task.savedEvidenceReview?.version === kind &&
          task.savedEvidenceReview.evidenceDigest ===
            savedEvidenceDigest(run, task)
        );
      return (
        task.status === "completed" &&
        run.events.some((e) => {
          if (e.taskId !== taskId || e.type !== "evaluation.reopened")
            return false;
          try {
            // Earlier Excel records predate the explicit kind discriminator.
            return (
              (JSON.parse(e.detail ?? "{}").reevaluationKind ??
                "excel-preparation") === kind
            );
          } catch {
            return false;
          }
        })
      );
    };
    if (alreadyReviewed(initial)) return initial;
    const evidenceOptions = (
      task: TaskState,
    ): Pick<
      EvaluationContext,
      | "savedEvidenceReviewVersion"
      | "preparationAllowance"
      | "driveCommentFormatAllowance"
    > => {
      if (kind === savedEvidenceReviewVersion) {
        if (task.role !== "researcher" && task.role !== "operator")
          throw new WorkflowUnavailable(
            "Saved evidence reviews require a rejected researcher or operator task.",
          );
        return { savedEvidenceReviewVersion };
      }
      if (kind === "excel-preparation") {
        if (
          task.role !== "productivity" ||
          !task.checkpoint?.calls.some((c) =>
            c.name.startsWith("mcp__excel-live__"),
          )
        )
          throw new WorkflowUnavailable(
            "Only rejected Excel results with complete, settled evidence can be reevaluated.",
          );
        return { preparationAllowance: { tools: ["load_tools"], reason } };
      }
      const formatEvidence = observedDriveCommentFormat(task);
      if (task.role !== "productivity" || !formatEvidence)
        throw new WorkflowUnavailable(
          "Only rejected Drive comment results with complete, settled format evidence can be reevaluated.",
        );
      return {
        driveCommentFormatAllowance: { ...formatEvidence, kind, reason },
      };
    };
    const validate = (run: Workflow) => {
      const task = taskIn(run, taskId);
      if (
        run.status !== "failed" ||
        task.status !== "failed" ||
        !task.outcome ||
        task.verdict?.accepted !== false ||
        !task.checkpoint?.calls.length ||
        task.checkpoint.calls.some(
          (c) => c.state !== "completed" || c.result === undefined,
        ) ||
        run.tasks.some(
          (t) => t.status === "running" || t.status === "reviewing",
        ) ||
        task.dependsOn.some((dep) => taskIn(run, dep).status !== "completed")
      )
        throw new WorkflowUnavailable(
          kind === "excel-preparation"
            ? "Only rejected Excel results with complete, settled evidence can be reevaluated."
            : kind === "google-drive-comment-v1"
              ? "Only rejected Drive comment results with complete, settled format evidence can be reevaluated."
              : "Only rejected researcher or operator results with settled recorded evidence can be reevaluated.",
        );
      return evidenceOptions(task);
    };
    validate(initial);
    const lease = randomUUID();
    if (!(await store.acquire(scope, id, lease)))
      throw new WorkflowUnavailable("This workflow is busy.");
    const { signal, stop } = keepLease(scope, id, lease, parent);
    const mutate = (change: (run: Workflow) => void) =>
      store.update(scope, id, change, lease);
    let opened = false;
    try {
      signal.throwIfAborted();
      const leased = await store.get(scope, id);
      if (alreadyReviewed(leased)) return leased;
      const prepared = await mutate((run) => {
        const options = validate(run);
        const task = taskIn(run, taskId);
        run.events.push({
          at: new Date().toISOString(),
          taskId,
          type: "evaluation.reopened",
          model: agentModels.evaluator.model,
          detail: JSON.stringify({
            reason,
            reevaluationKind: kind,
            allowedPreparationTools: options.preparationAllowance?.tools,
            driveCommentFormatAllowance: options.driveCommentFormatAllowance,
            previousVerdict: task.verdict,
          }),
        });
        // An expired maintenance lease must never turn into an executable workflow on restart.
        if (kind !== savedEvidenceReviewVersion) {
          task.status = "reviewing";
          run.status = "running";
        }
      });
      if (prepared.status === "cancelled") return prepared;
      opened = true;
      const task = taskIn(prepared, taskId);
      const outcome = task.outcome;
      if (!outcome)
        throw new WorkflowUnavailable(
          "Saved evaluation evidence is unavailable.",
        );
      // Copies prevent even an evaluator implementation from modifying stored observations.
      const checked = checkAcceptance(task, outcome);
      const evidenceDigest =
        kind === savedEvidenceReviewVersion
          ? savedEvidenceDigest(prepared, task)
          : undefined;
      const verdict =
        checked ??
        (await evaluate(
          structuredClone(task),
          structuredClone(outcome),
          signal,
          {
            workflowId: id,
            workflowObjective: prepared.objective,
            calendar: workflowCalendar(prepared.createdAt, prepared.timeZone),
            stage: "evaluating",
            operatorCorrections: verifiedOperatorCorrections(prepared, task),
            ...evidenceOptions(task),
            completedDependencies: task.dependsOn.map((dep) => {
              const source = taskIn(prepared, dep);
              return {
                id: source.id,
                status: source.status,
                outcome: structuredClone(source.outcome),
                verdict: structuredClone(source.verdict),
              };
            }),
          },
        ));
      signal.throwIfAborted();
      return await mutate((run) => {
        const current = taskIn(run, taskId);
        if (evidenceDigest && current.verdict) {
          if (savedEvidenceDigest(run, current) !== evidenceDigest)
            throw new WorkflowUnavailable(
              "The saved evidence changed during evaluation.",
            );
          current.savedEvidenceReview = {
            version: savedEvidenceReviewVersion,
            evidenceDigest,
            previousVerdict: current.verdict,
          };
        }
        current.verdict = verdict;
        current.status = verdict.accepted ? "completed" : "failed";
        if (verdict.accepted) delete current.reason;
        else
          current.reason =
            "Reevaluation rejected the saved evidence; no actions were repeated.";
        run.events.push({
          at: new Date().toISOString(),
          taskId,
          type: verdict.accepted
            ? "evaluation.accepted"
            : "evaluation.rejected",
          model: checked ? undefined : agentModels.evaluator.model,
          detail: checked
            ? checked.feedback
            : "Evaluation only; saved tool calls, results and attempts preserved.",
        });
        run.status = run.tasks.every((t) => t.status === "completed")
          ? "completed"
          : run.tasks.some((t) => t.status === "failed")
            ? "failed"
            : "waiting";
      });
    } catch (error) {
      const current = await store.get(scope, id);
      if (current.status === "cancelled") return current;
      if (!opened) throw error;
      await mutate((run) => {
        if (kind !== savedEvidenceReviewVersion) {
          taskIn(run, taskId).status = "failed";
          taskIn(run, taskId).reason =
            "Reevaluation interrupted; saved evidence and prior verdict preserved.";
          run.status = "failed";
        }
        run.events.push({
          at: new Date().toISOString(),
          taskId,
          type: "evaluation.interrupted",
          detail: error instanceof Error ? error.name : "UnknownError",
        });
      });
      throw error;
    } finally {
      stop();
      await store.release(scope, id, lease);
    }
  }
  async function execute(
    scope: Scope,
    id: string,
    runner: Runner,
    evaluate: Evaluator,
    parent?: AbortSignal,
    retryFailedTaskIds: readonly string[] = [],
    resumeInstructions?: string,
  ) {
    const initial = await store.get(scope, id);
    validateResumeInstructions(initial, retryFailedTaskIds, resumeInstructions);
    if (retryFailedTaskIds.length)
      validateFailedTaskRetry(initial, retryFailedTaskIds);
    if (
      ["completed", "cancelled", "failed"].includes(initial.status) &&
      !retryFailedTaskIds.length
    )
      return initial;
    const lease = randomUUID();
    if (!(await store.acquire(scope, id, lease))) return store.get(scope, id);
    const { signal, stop } = keepLease(scope, id, lease, parent);
    const mutate = (change: (run: Workflow) => void) =>
      store.update(scope, id, change, lease);
    try {
      await mutate((run) => {
        if (retryFailedTaskIds.length) {
          validateFailedTaskRetry(run, retryFailedTaskIds);
          validateResumeInstructions(
            run,
            retryFailedTaskIds,
            resumeInstructions,
          );
          for (const taskId of retryFailedTaskIds) {
            const task = taskIn(run, taskId);
            if (resumeInstructions !== undefined) {
              const instructions = resumeInstructions.trim();
              task.checkpoint ??= initialSpecialistCheckpoint(
                task,
                task.dependsOn.map((dependencyId) => {
                  const dependency = taskIn(run, dependencyId);
                  if (dependency.status !== "completed" || !dependency.outcome)
                    throw new WorkflowUnavailable(
                      "Resume context requires completed dependency outcomes.",
                    );
                  return { id: dependency.id, outcome: dependency.outcome };
                }),
                run.id,
                run.objective,
              );
              const inputIndex = task.checkpoint.input.length;
              task.checkpoint.input.push({
                role: "user",
                content: JSON.stringify({
                  source: "orchestrator_resume",
                  workflowId: run.id,
                  taskId,
                  instructions,
                  scope: RESUME_SCOPE,
                }),
              });
              run.events.push({
                at: new Date().toISOString(),
                taskId,
                type: "task.resume_instructions",
                detail: JSON.stringify({
                  source: "orchestrator_resume",
                  inputIndex,
                  characters: instructions.length,
                  sha256: createHash("sha256")
                    .update(instructions)
                    .digest("hex"),
                }),
              });
            }
            run.events.push({
              at: new Date().toISOString(),
              taskId,
              type: "task.retry_requested",
              model: agentModels[task.role].model,
              detail: task.reason?.slice(0, 2000),
            });
            task.status = "pending";
            delete task.reason;
          }
        }
        run.status = "running";
        for (const task of run.tasks) {
          if (task.status === "running") {
            for (const call of task.checkpoint?.calls ?? [])
              if (call.state === "executing") call.state = "uncertain";
            task.status = task.checkpoint?.calls.some(
              (c) => c.state === "uncertain",
            )
              ? "waiting"
              : "pending";
          }
          if (
            task.status === "waiting" &&
            !task.checkpoint?.calls.some((c) =>
              ["waiting", "uncertain"].includes(c.state),
            )
          )
            task.status = task.outcome ? "reviewing" : "pending";
        }
      });
      while (!signal.aborted) {
        const run = await store.get(scope, id);
        if (run.status === "cancelled") return run;
        const ready = run.tasks.filter(
          (t) =>
            (t.status === "pending" || t.status === "reviewing") &&
            t.dependsOn.every(
              (dep) =>
                run.tasks.find((d) => d.id === dep)?.status === "completed",
            ),
        );
        // A single shared computer is a harness resource, never a model-declared lock.
        let computerTaken = false;
        const needsComputer = (task: TaskState) =>
          task.status !== "reviewing" && computerRoles.has(task.role);
        let batch = ready
          .filter((task) => {
            if (needsComputer(task)) {
              if (computerTaken) return false;
              computerTaken = true;
            }
            return true;
          })
          .slice(0, 2);
        if (!batch.length) break;
        const wantsComputer = batch.some(needsComputer);
        const ownsComputer =
          wantsComputer && (await store.acquireComputer(scope, lease));
        if (wantsComputer && !ownsComputer)
          batch = ready.filter((task) => !needsComputer(task)).slice(0, 2);
        if (!batch.length) {
          try {
            await delay(500, undefined, { signal });
          } catch {
            break;
          }
          continue;
        }
        await Promise.all(
          batch.map(async (task) => {
            try {
              let outcome = task.outcome;
              if (task.status !== "reviewing" || !outcome) {
                await mutate((doc) => {
                  const current = taskIn(doc, task.id);
                  current.status = "running";
                  if (!current.checkpoint) current.attempt++;
                  doc.events.push({
                    at: new Date().toISOString(),
                    taskId: task.id,
                    type: "agent.started",
                    model: agentModels[task.role].model,
                  });
                });
                const latestRun = await store.get(scope, id);
                const latest = taskIn(latestRun, task.id);
                outcome = await runner({
                  workflowId: id,
                  workflowObjective: run.objective,
                  calendar: workflowCalendar(run.createdAt, run.timeZone),
                  operatorCorrections: verifiedOperatorCorrections(
                    latestRun,
                    latest,
                  ),
                  task: latest,
                  dependencies: task.dependsOn.map((dep) => {
                    const source = taskIn(run, dep);
                    if (!source.outcome)
                      throw new Error("Dependency result is missing.");
                    return { id: dep, outcome: source.outcome };
                  }),
                  signal,
                  checkpoint: async (state) => {
                    signal.throwIfAborted();
                    await mutate((doc) => {
                      taskIn(doc, task.id).checkpoint = structuredClone(state);
                    });
                  },
                });
                signal.throwIfAborted();
                await mutate((doc) => {
                  const current = taskIn(doc, task.id);
                  current.outcome = outcome;
                  current.status = "reviewing";
                });
              }
              const reviewed = taskIn(await store.get(scope, id), task.id);
              const checked = checkAcceptance(reviewed, outcome);
              const verdict =
                checked ??
                (await evaluate(reviewed, outcome, signal, {
                  workflowId: id,
                  workflowObjective: run.objective,
                  calendar: workflowCalendar(run.createdAt, run.timeZone),
                  stage: "evaluating",
                  operatorCorrections: verifiedOperatorCorrections(
                    run,
                    reviewed,
                  ),
                  completedDependencies: reviewed.dependsOn.map((id) => {
                    const dependency = taskIn(run, id);
                    return {
                      id,
                      status: dependency.status,
                      outcome: dependency.outcome,
                      verdict: dependency.verdict,
                    };
                  }),
                }));
              signal.throwIfAborted();
              await mutate((doc) => {
                const current = taskIn(doc, task.id);
                current.verdict = verdict;
                if (verdict.accepted) {
                  if (checked && current.outcome)
                    current.outcome = checkedOutcome(current, current.outcome);
                  current.status = "completed";
                  delete current.reason;
                } else if (
                  current.role === "researcher" &&
                  verdict.pendingClaims !== undefined
                ) {
                  // The saved claim IDs are the scope of the next review. Replaying the
                  // original research objective could query already settled subjects.
                  current.status = "failed";
                  current.reason = verdict.pendingClaims.length
                    ? "La investigación conserva afirmaciones pendientes. Revisa sus identificadores con la evidencia oficial."
                    : verdict.feedback;
                } else if (current.attempt < 2) {
                  current.status = "pending";
                  if (current.checkpoint) {
                    // Every role corrects from its observations and signed model turns,
                    // including when correction pauses and resumes after a restart.
                    current.attempt++;
                    delete current.checkpoint.final;
                    current.checkpoint.steps = 0;
                    current.checkpoint.input.push({
                      role: "user",
                      content: JSON.stringify({
                        correction: verdict.feedback.slice(0, 2000),
                        instruction:
                          "Correct the result using the saved tool observations. Do not repeat completed work merely to repair a report. Perform only additional work required by the feedback and already authorized by the task; rerun relevant tests after code changes. Do not repeat completed cloud mutations. State missing evidence explicitly; never invent it. Evaluation and final chat delivery are handled by the engine and orchestrator, not by you.",
                      }),
                    });
                    // A pause during correction must resume the agent, not review
                    // the previous rejected outcome a second time.
                    delete current.outcome;
                  } else delete current.checkpoint;
                  current.reason = verdict.feedback;
                } else {
                  current.status = "failed";
                  current.reason =
                    "Evaluation rejected the result after two attempts.";
                }
                doc.events.push({
                  at: new Date().toISOString(),
                  taskId: task.id,
                  type: verdict.accepted
                    ? "evaluation.accepted"
                    : "evaluation.rejected",
                  model: checked ? undefined : agentModels.evaluator.model,
                  ...(checked ? { detail: checked.feedback } : {}),
                });
              });
            } catch (error) {
              console.error(
                JSON.stringify({
                  type: "workflow-failure-diagnostic",
                  error: error instanceof Error ? error.name : "unknown",
                  ...(error instanceof ModelInputBudgetError
                    ? {
                        estimatedInputTokens: error.estimatedInputTokens,
                        inputTokenLimit: error.inputTokenLimit,
                      }
                    : {}),
                  modelStatus:
                    error instanceof Error
                      ? error.message.match(/Model request failed \(\d+\)/)?.[0]
                      : undefined,
                  frames:
                    error instanceof Error
                      ? error.stack
                          ?.split("\n")
                          .filter((line) => /^\s+at /.test(line))
                          .slice(0, 3)
                      : [],
                }),
              );
              await mutate((doc) => {
                const current = taskIn(doc, task.id);
                current.status =
                  error instanceof WorkflowWaiting || signal.aborted
                    ? "waiting"
                    : "failed";
                current.reason =
                  error instanceof WorkflowWaiting
                    ? error.message
                    : signal.aborted
                      ? "Execution interrupted; inspect checkpoints before resuming."
                      : error instanceof ModelInputBudgetError ||
                          (error instanceof Error &&
                            error.name === "ModelRequestError")
                        ? error.message
                        : "Agent or provider failed; no dependent task was executed.";
                doc.events.push({
                  at: new Date().toISOString(),
                  taskId: task.id,
                  type:
                    current.status === "failed"
                      ? "agent.failed"
                      : "agent.waiting",
                  model: agentModels[task.role].model,
                  detail: current.reason,
                });
              });
            }
          }),
        );
        if (ownsComputer) await store.releaseComputer(scope, lease);
      }
      return await mutate((run) => {
        if (run.status === "cancelled") return;
        run.status = run.tasks.every((t) => t.status === "completed")
          ? "completed"
          : run.tasks.some((t) => t.status === "failed")
            ? "failed"
            : "waiting";
      });
    } finally {
      stop();
      await store.releaseComputer(scope, lease);
      await store.release(scope, id, lease);
    }
  }
  async function reevaluateSavedEvidence(
    scope: Scope,
    id: string,
    taskId: string,
    evaluate: Evaluator,
    reason: string,
    parent?: AbortSignal,
  ) {
    return reevaluateSaved(
      savedEvidenceReviewVersion,
      scope,
      id,
      taskId,
      evaluate,
      reason,
      parent,
    );
  }
  async function reviewPendingResearchClaims(
    scope: Scope,
    id: string,
    taskId: string,
    manifest: PendingResearchManifest,
    collect: CollectPendingEvidence,
    evaluate: PendingClaimEvaluator,
    parent?: AbortSignal,
  ) {
    await store.get(scope, id);
    const lease = randomUUID();
    if (!(await store.acquire(scope, id, lease)))
      throw new WorkflowUnavailable("This workflow is busy.");
    const { signal, stop } = keepLease(scope, id, lease, parent);
    try {
      return await runPendingResearchReview(
        store,
        scope,
        id,
        taskId,
        manifest,
        collect,
        evaluate,
        pendingResearchBaseline,
        lease,
        signal,
      );
    } finally {
      stop();
      await store.release(scope, id, lease);
    }
  }
  return {
    execute,
    reviewPendingResearchClaims,
    cancel,
    reevaluateExcel,
    reevaluateDriveComment,
    reevaluateSavedEvidence,
  };
}
