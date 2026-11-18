import { expect, test } from "bun:test";
import { estimateTokens } from "@openbot/shared/model-budget";
import type { Workflow } from "../src/openduet/multiagent/contracts";
import { publicWorkflow } from "../src/openduet/multiagent/contracts";
import { workflowProgressResult } from "../src/openduet/multiagent/progress-result";

function fixture(): Workflow {
  const outcome = {
    text: "Observed and verified. ".repeat(150),
    evidence: ["Exact evidence retained. ".repeat(80)],
    artifacts: ["https://example.invalid/synthetic-file"],
  };
  return {
    id: "synthetic-workflow",
    ownerId: "synthetic-owner",
    botId: "openduet",
    threadId: "synthetic-thread",
    sourceRunId: "synthetic-run",
    objective: "Synthetic plan. ".repeat(200),
    status: "waiting",
    createdAt: "2026-11-11T00:00:00.000Z",
    updatedAt: "2026-11-11T00:01:00.000Z",
    events: [{ at: "2026-11-11T00:01:00.000Z", type: "evaluation.accepted" }],
    tasks: ["docs", "sheets", "slides", "comments"].map((id, index) => ({
      id,
      role: "productivity",
      objective: "Synthetic task instructions. ".repeat(100),
      acceptance: ["Retain prior data and verify the requested change."],
      dependsOn: index ? [["docs", "sheets", "slides"][index - 1]] : [],
      status: index < 2 ? "completed" : index === 2 ? "waiting" : "pending",
      attempt: index < 3 ? 1 : 0,
      ...(index < 2
        ? {
            outcome,
            verdict: {
              accepted: true,
              feedback: "Accepted evidence. ".repeat(60),
            },
          }
        : {}),
      ...(index === 2
        ? {
            reason: "Approval required.",
            checkpoint: {
              input: [],
              steps: 2,
              calls: [
                {
                  id: "pending-slide-call",
                  name: "mcp__google-drive__batch_update_presentation",
                  args: {
                    fileId: "synthetic-presentation",
                    requests: '[{"insertText":{"text":"synthetic"}}]',
                  },
                  state: "waiting" as const,
                },
              ],
            },
          }
        : {}),
    })),
  };
}

test("approval progress fits without repeating the plan or completed evidence and preserves action identities", () => {
  const run = fixture();
  const before = structuredClone(run);
  const result = workflowProgressResult(run);
  expect(JSON.stringify(result).length).toBeLessThan(
    JSON.stringify(publicWorkflow(run)).length / 4,
  );
  // A four-stage office DAG after two approvals used to resend both large outcomes
  // plus every objective; the orchestrator only needs the next exact action now.
  expect(estimateTokens(publicWorkflow(run))).toBeGreaterThan(6000);
  expect(estimateTokens(result)).toBeLessThan(1000);
  expect(estimateTokens(result)).toBeLessThan(
    estimateTokens(publicWorkflow(run)) / 4,
  );
  expect(result.tasks[0].status).toBe("completed");
  expect(result.tasks[0].verdict).toEqual({ accepted: true });
  expect(result.tasks[0]).not.toHaveProperty("outcome");
  expect(result.tasks[2].pendingAction).toEqual([
    {
      callId: "pending-slide-call",
      tool: "mcp__google-drive__batch_update_presentation",
    },
  ]);
  expect(result.resultsDeferred).toContain("get_multi_agent_workflow");
  expect(run).toEqual(before);
  expect(publicWorkflow(run).tasks[0].outcome).toEqual(before.tasks[0].outcome);
});

test("uncertain actions and failed reasons remain visible and cannot be mistaken for approval waits", () => {
  const run = fixture();
  run.tasks[2].checkpoint!.calls[0].state = "uncertain";
  run.tasks[2].reason = "The effect is unknown; reconcile before proceeding.";
  const result = workflowProgressResult(run);
  expect(result.tasks[2].pendingAction).toEqual([]);
  expect(result.tasks[2].uncertainActions).toEqual(["pending-slide-call"]);
  expect(result.tasks[2].reason).toBe(run.tasks[2].reason);
});

test("terminal progress returns exact accepted evidence, artifacts and evaluations for final reporting", () => {
  for (const status of ["completed", "failed", "cancelled"] as const) {
    const run = fixture();
    run.status = status;
    const result = workflowProgressResult(run);
    expect(result.tasks[0].outcome).toEqual(run.tasks[0].outcome);
    expect(result.tasks[0].verdict).toEqual(run.tasks[0].verdict);
    expect(result).not.toHaveProperty("resultsDeferred");
    expect(result).not.toHaveProperty("objective");
    expect(result).not.toHaveProperty("events");
  }
});
