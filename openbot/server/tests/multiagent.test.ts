import { expect, test } from "bun:test";
import { openDuetModels } from "../src/openduet/model-selection";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { ModelInputBudgetError } from "@openbot/shared/model-fetch";
import { z } from "zod";
import { ApprovalRefusedError } from "../src/approvals/types";
import { WorkspaceNotFoundError } from "../src/computer/client";
import { checkAcceptance } from "../src/openduet/multiagent/acceptance";
import {
  agentModels,
  gemini4Enabled,
  type Checkpoint,
  planSchema,
  publicWorkflow,
  roles,
  type Task,
  type Workflow,
  WorkflowWaiting,
} from "../src/openduet/multiagent/contracts";
import {
  createWorkflowEngine,
  pendingResearchBaseline,
  type Runner,
  validateFailedTaskRetry,
} from "../src/openduet/multiagent/engine";
import {
  createModelCall,
  type ModelCall,
} from "../src/openduet/multiagent/models";
import type {
  ClaimFinding,
  PendingClaimEvaluator,
} from "../src/openduet/multiagent/pending-claims";
import type {
  CollectPendingEvidence,
  PendingResearchManifest,
} from "../src/openduet/multiagent/pending-research-review";
import { createProgrammingConsultant } from "../src/openduet/multiagent/programming-consultant";
import {
  connectorForSpecialist,
  createAgentRunner,
  createEvaluator,
  roleAllowsTool,
} from "../src/openduet/multiagent/runners";
import {
  newWorkflow,
  type Scope,
  type WorkflowStore,
} from "../src/openduet/multiagent/store";
import { workflowToolOutput } from "../src/openduet/multiagent/tool-output";
import type { ResearchEvidence } from "../src/openduet/research-evidence";
import { SpecialistFailure } from "../src/openduet/specialists";
import { GEOSPATIAL_EVALUATION_UNAVAILABLE, GeospatialModelUnavailable } from "../src/openduet/orchestration-failover";
import { workflowProgressResult } from "../src/openduet/multiagent/progress-result";

test("provider throttling pauses a workflow while authentication errors remain terminal", async () => {
  const oldBase = process.env.OPENAI_BASE_URL;
  process.env.OPENAI_BASE_URL = "https://synthetic.example.test/openai/v1";
  try {
    const busy = createModelCall(
      "synthetic",
      (async () => new Response("", { status: 429 })) as typeof fetch,
    );
    await expect(
      busy(
        "synthetic-busy",
        "low",
        { input: "synthetic" },
        new AbortController().signal,
      ),
    ).rejects.toBeInstanceOf(WorkflowWaiting);
    const denied = createModelCall(
      "synthetic",
      (async () => new Response("", { status: 401 })) as typeof fetch,
    );
    await expect(
      denied(
        "synthetic-denied",
        "low",
        { input: "synthetic" },
        new AbortController().signal,
      ),
    ).rejects.toThrow("Model request failed (401)");
  } finally {
    if (oldBase === undefined) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = oldBase;
  }
});

test("the model adapter propagates input admission errors without provider calls or quota waiting", async () => {
  const oldBase = process.env.OPENAI_BASE_URL;
  process.env.OPENAI_BASE_URL = "https://synthetic.example.test/openai/v1";
  let providerCalls = 0;
  try {
    const call = createModelCall("synthetic", (async () => {
      providerCalls++;
      return new Response();
    }) as typeof fetch);
    await expect(
      call(
        "synthetic-input-budget",
        "low",
        {
          input: "private-synthetic-content".repeat(200000),
        },
        new AbortController().signal,
      ),
    ).rejects.toBeInstanceOf(ModelInputBudgetError);
    expect(providerCalls).toBe(0);
  } finally {
    if (oldBase === undefined) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = oldBase;
  }
});

const scope = { ownerId: "alice", botId: "bot", threadId: "thread" };
const task = (
  id: string,
  role: Task["role"] = "memory",
  dependsOn: string[] = [],
): Task => ({
  id,
  role,
  dependsOn,
  objective: `Task ${id}`,
  acceptance: ["Return an accurate result"],
});
const outcome = {
  text: "Verified result",
  evidence: ["actual check"],
  artifacts: [],
};
const accepted = async () => ({ accepted: true, feedback: "Verified" });
function memoryStore() {
  const rows = new Map<string, Workflow>();
  const keys = new Map<string, string>();
  const leases = new Map<string, string>();
  const computers = new Map<string, string>();
  const check = (s: Scope, id: string) => {
    const value = rows.get(id);
    if (
      !value ||
      value.ownerId !== s.ownerId ||
      value.botId !== s.botId ||
      value.threadId !== s.threadId
    )
      throw new Error("Not found");
    return value;
  };
  const store: WorkflowStore = {
    async create(s, key, run, plan) {
      const k = JSON.stringify([s, key]);
      if (keys.has(k)) return structuredClone(check(s, keys.get(k)!));
      const value = newWorkflow(s, run, plan);
      rows.set(value.id, value);
      keys.set(k, value.id);
      return structuredClone(value);
    },
    async get(s, id) {
      return structuredClone(check(s, id));
    },
    async update(s, id, change, lease) {
      if (lease && leases.get(id) !== lease) throw new Error("Lease lost");
      const value = check(s, id);
      if (value.status !== "cancelled") change(value);
      return structuredClone(value);
    },
    async acquire(s, id, lease) {
      check(s, id);
      if (leases.has(id)) return false;
      leases.set(id, lease);
      return true;
    },
    async release(_s, id, lease) {
      if (leases.get(id) === lease) leases.delete(id);
    },
    async renew(_s, id, lease) {
      return leases.get(id) === lease;
    },
    async acquireComputer(s, lease) {
      if (computers.has(s.botId) && computers.get(s.botId) !== lease)
        return false;
      computers.set(s.botId, lease);
      return true;
    },
    async releaseComputer(s, lease) {
      if (computers.get(s.botId) === lease) computers.delete(s.botId);
    },
  };
  return store;
}
async function setup(tasks: Task[]) {
  const store = memoryStore();
  const run = await store.create(
    scope,
    "request",
    "run",
    planSchema.parse({ objective: "Example", tasks }),
  );
  return { store, run, engine: createWorkflowEngine(store) };
}

const priorEvidenceVerdict = {
  accepted: false,
  feedback: "Receipt tail was missing.",
};
const savedReviewReason =
  "Review the recorded observations without rerunning the task.";
async function savedReviewFixture(role: Task["role"]) {
  const fixture = await setup([
    task("source", role),
    task("next", "operator", ["source"]),
  ]);
  await fixture.store.update(scope, fixture.run.id, (run) => {
    run.status = "failed";
    Object.assign(run.tasks[0], {
      status: "failed",
      attempt: 2,
      reason: "Original rejection",
      outcome: structuredClone(outcome),
      verdict: structuredClone(priorEvidenceVerdict),
      checkpoint: {
        steps: 1,
        input: [],
        calls: [
          {
            id: "receipt",
            name:
              role === "researcher"
                ? "vertex_grounded_research"
                : "computer_run_command",
            args: {},
            state: "completed",
            result: `${"x".repeat(7000)} tail`,
          },
        ],
      },
    });
    run.events.push({
      at: run.createdAt,
      type: "evaluation.rejected",
      taskId: "source",
      detail: priorEvidenceVerdict.feedback,
    });
  });
  return fixture;
}

const examplePage = "https://openai.com/index/synthetic-test";
const observedQuote = "This synthetic plan includes the example feature.";
const readAt = "2026-01-01T00:00:00.000Z";
const recordedPages: ResearchEvidence = {
  version: 1,
  queries: [],
  grounding: [],
  supports: [],
  pages: [
    {
      requestedUrl: examplePage,
      directUrl: examplePage,
      retrievedAt: readAt,
      status: "read",
      passages: [{ text: observedQuote }],
    },
  ],
};
const planClaim = {
  id: "plan",
  statement: "The synthetic plan includes a feature.",
  status: "pending" as const,
};
const historicalClaim = {
  id: "past",
  statement: "The prior run issued a particular search.",
  requiresOriginalTrace: true as const,
  status: "pending" as const,
};
const verifiedPlan: ClaimFinding = {
  id: planClaim.id,
  status: "confirmed",
  reason: "Quoted plan description.",
  citations: [{ url: examplePage, quote: observedQuote, retrievedAt: readAt }],
};
async function pendingReviewFixture() {
  const fixture = await savedReviewFixture("researcher");
  const original = await fixture.store.get(scope, fixture.run.id);
  const t = original.tasks[0]!;
  const observed = t.checkpoint!.calls[0]!;
  const manifest: PendingResearchManifest = {
    requestKey: "official-pages-1",
    expectedEvidenceDigest: pendingResearchBaseline(original, t),
    claims: [
      {
        id: "frozen",
        statement: "Previously established",
        status: "confirmed",
        reference: {
          workflowId: original.id,
          taskId: t.id,
          callId: observed.id,
          sha256: createHash("sha256").update(observed.result!).digest("hex"),
        },
      },
      planClaim,
      historicalClaim,
    ],
    sourceUrls: [examplePage],
  };
  return { ...fixture, original, manifest };
}
test("a targeted review sends only selected pending claims and preserves the remaining questions for later", async () => {
  const { engine, original, manifest } = await pendingReviewFixture();
  manifest.claims.push({
    id: "safety",
    statement: "The synthetic model has a safety classification.",
    status: "pending",
  });
  const searchBatches: string[][] = [];
  const evaluationBatches: string[][] = [];
  const review = (requestKey: string, targetClaimIds: string[]) =>
    engine.reviewPendingResearchClaims(
      scope,
      original.id,
      "source",
      { ...manifest, requestKey, targetClaimIds },
      async (claims) => {
        searchBatches.push(claims.map((c) => c.id));
        return recordedPages;
      },
      async (claims) => {
        evaluationBatches.push(claims.map((c) => c.id));
        return claims.map((c) => ({ ...verifiedPlan, id: c.id }));
      },
    );
  for (const invalid of [[], ["unknown"], ["frozen"], ["safety", "safety"]])
    await expect(review("invalid", invalid)).rejects.toThrow();
  const first = await review("safety-source", ["safety"]);
  expect(first.tasks[0]!.pendingResearchReviews![0]!.manifest.claims).toEqual(
    manifest.claims,
  );
  expect(await review("safety-source", ["safety"])).toEqual(first);
  await expect(review("safety-source", ["plan"])).rejects.toThrow(
    "does not match",
  );
  const second = await review("plan-source", ["safety", "plan"]);
  expect(searchBatches).toEqual([["safety"], ["plan"]]);
  expect(evaluationBatches).toEqual(searchBatches);
  const { pendingResearchReviews, ...history } = second.tasks[0]!;
  expect(pendingResearchReviews?.[0]).toEqual(
    first.tasks[0]!.pendingResearchReviews![0],
  );
  expect(pendingResearchReviews?.map((r) => r.pendingClaimIds)).toEqual(
    searchBatches,
  );
  expect(history).toEqual(original.tasks[0]!);
});

test("research supplements keep historical receipts and confirmed claims, including across repeated requests", async () => {
  const { engine, run, store, manifest, original } =
    await pendingReviewFixture();
  let collections = 0,
    evaluations = 0;
  const collect: CollectPendingEvidence = async (claims) => {
    collections++;
    expect(claims.map((c) => c.id)).toEqual(["plan"]);
    return structuredClone(recordedPages);
  };
  const evaluate: PendingClaimEvaluator = async (claims, evidence) => {
    evaluations++;
    expect(claims.map((c) => c.id)).toEqual(["plan", "past"]);
    expect(evidence).toEqual(recordedPages);
    return [verifiedPlan];
  };
  const review = (m = manifest) =>
    engine.reviewPendingResearchClaims(
      scope,
      run.id,
      "source",
      m,
      collect,
      evaluate,
    );
  const saved = await review();
  expect(saved.status).toBe(original.status);
  const { pendingResearchReviews, ...historical } = saved.tasks[0]!;
  expect(historical).toEqual(original.tasks[0]!);
  expect(saved.tasks[1]).toEqual(original.tasks[1]);
  expect(pendingResearchReviews?.[0]?.findings?.map((c) => c.status)).toEqual([
    "confirmed",
    "pending",
  ]);
  expect(await review()).toEqual(saved);
  expect([collections, evaluations]).toEqual([1, 1]);
  const second = await engine.reviewPendingResearchClaims(
    scope,
    run.id,
    "source",
    { ...manifest, requestKey: "second" },
    async () => {
      throw Error("no search needed");
    },
    async (claims) => {
      expect(claims.map((c) => c.id)).toEqual(["past"]);
      return [];
    },
  );
  expect(second.tasks[0]!.pendingResearchReviews?.[1]?.pendingClaimIds).toEqual(
    ["past"],
  );
  await expect(review({ ...manifest, claims: [planClaim] })).rejects.toThrow();
  expect(
    (await store.get(scope, run.id)).tasks[0]!.pendingResearchReviews,
  ).toHaveLength(2);
});
test("an interrupted claim evaluator resumes from durable evidence; no duplicate collection or unsigned citations", async () => {
  const { engine, run, manifest } = await pendingReviewFixture();
  let collections = 0;
  const collect = async () => {
    collections++;
    return recordedPages;
  };
  await expect(
    engine.reviewPendingResearchClaims(
      scope,
      run.id,
      "source",
      manifest,
      collect,
      async () => {
        throw Error("model offline");
      },
    ),
  ).rejects.toThrow("model offline");
  await expect(
    engine.reviewPendingResearchClaims(
      scope,
      run.id,
      "source",
      { ...manifest, requestKey: "another" },
      collect,
      async () => [],
    ),
  ).rejects.toThrow("Resume");
  const saved = await engine.reviewPendingResearchClaims(
    scope,
    run.id,
    "source",
    manifest,
    collect,
    async () => [
      {
        ...verifiedPlan,
        citations: [
          {
            url: examplePage,
            quote: "invented quotation",
            retrievedAt: readAt,
          },
        ],
      },
    ],
  );
  expect(collections).toBe(1);
  expect(
    saved.tasks[0]!.pendingResearchReviews?.[0]?.findings?.map((c) => c.status),
  ).toEqual(["pending", "pending"]);
});
test("scope, source hash, feed URL and recorded pending claims are enforced before a research request", async () => {
  const { engine, run, store, manifest } = await pendingReviewFixture();
  let calls = 0;
  const collect = async () => {
    calls++;
    return recordedPages;
  };
  const review = (m: PendingResearchManifest, s = scope) =>
    engine.reviewPendingResearchClaims(
      s,
      run.id,
      "source",
      m,
      collect,
      async () => [],
    );
  await expect(
    review(manifest, { ...scope, ownerId: "other" }),
  ).rejects.toThrow();
  await expect(
    review({ ...manifest, expectedEvidenceDigest: "0".repeat(64) }),
  ).rejects.toThrow();
  await expect(
    review({ ...manifest, sourceUrls: ["https://openai.com/news/rss.xml"] }),
  ).rejects.toThrow();
  const bad = structuredClone(manifest);
  const confirmed = bad.claims[0]!;
  if (confirmed.status === "confirmed")
    confirmed.reference.sha256 = "f".repeat(64);
  await expect(review(bad)).rejects.toThrow("historical receipt");
  const fresh = await store.update(scope, run.id, (doc) => {
    doc.tasks[0]!.verdict!.pendingClaims = [
      { id: "generated", statement: "A different pending question" },
    ];
  });
  await expect(
    review({
      ...manifest,
      expectedEvidenceDigest: pendingResearchBaseline(fresh, fresh.tasks[0]!),
    }),
  ).rejects.toThrow("original evaluator");
  expect(calls).toBe(0);
});
test("an in-flight supplemental collection holds the lease; uncertain work does not repeat on retry", async () => {
  const { engine, run, manifest } = await pendingReviewFixture();
  const started = Promise.withResolvers<void>();
  const wait = Promise.withResolvers<void>();
  let count = 0;
  const collect = async () => {
    count++;
    started.resolve();
    await wait.promise;
    throw Error("transport interruption");
  };
  const perform = () =>
    engine.reviewPendingResearchClaims(
      scope,
      run.id,
      "source",
      manifest,
      collect,
      async () => [],
    );
  const first = perform();
  await started.promise;
  await expect(perform()).rejects.toThrow("busy");
  wait.resolve();
  await expect(first).rejects.toThrow("transport interruption");
  await expect(perform()).rejects.toThrow("may already have run");
  expect(count).toBe(1);
});

test.each(["researcher", "operator"] as const)(
  "a %s saved review preserves observations and never dispatches a dependent",
  async (role) => {
    const { store, run, engine } = await savedReviewFixture(role);
    const before = await store.get(scope, run.id);
    let evaluations = 0;
    const result = await engine.reevaluateSavedEvidence(
      scope,
      run.id,
      "source",
      async (source, report, _signal, context) => {
        evaluations++;
        expect(context?.savedEvidenceReviewVersion).toBe(
          "complete-receipts-v1",
        );
        expect(context?.preparationAllowance).toBeUndefined();
        expect(context?.driveCommentFormatAllowance).toBeUndefined();
        expect(context?.workflowObjective).toEqual(run.objective);
        expect(source.checkpoint!.calls[0].result?.endsWith(" tail")).toBe(
          true,
        );
        // The regular executor cannot resume this maintenance review after a process restart.
        expect((await store.get(scope, run.id)).status).toBe("failed");
        source.checkpoint!.calls.length = 0;
        report.text = "Detached evaluator input";
        return {
          accepted: role === "operator",
          feedback: "Receipt tail reviewed.",
        };
      },
      savedReviewReason,
    );
    expect(result.tasks[0].status).toBe(
      role === "operator" ? "completed" : "failed",
    );
    expect(result.status).toBe(role === "operator" ? "waiting" : "failed");
    expect(result.tasks[0].attempt).toBe(2);
    expect(result.tasks[0].outcome).toEqual(before.tasks[0].outcome);
    expect(result.tasks[0].checkpoint).toEqual(before.tasks[0].checkpoint);
    expect(result.tasks[1]).toEqual(before.tasks[1]);
    expect(result.tasks[0].savedEvidenceReview?.previousVerdict).toEqual(
      priorEvidenceVerdict,
    );
    expect(result.events[0]).toEqual(before.events[0]);
    expect(result.events.some((event) => event.type === "agent.started")).toBe(
      false,
    );
    // Idempotence is durable even after the rolling audit log rotates.
    await store.update(scope, run.id, (doc) => {
      doc.events.length = 0;
    });
    const again = await engine.reevaluateSavedEvidence(
      scope,
      run.id,
      "source",
      async () => {
        evaluations++;
        throw new Error("Reevaluated identical evidence twice");
      },
      savedReviewReason,
    );
    expect(again.tasks).toEqual(result.tasks);
    expect(evaluations).toBe(1);
  },
);

test("saved reviews require a settled checkpoint, matching scope, eligible role and free lease", async () => {
  const { store, run, engine } = await savedReviewFixture("operator");
  const review = (context = scope) =>
    engine.reevaluateSavedEvidence(
      context,
      run.id,
      "source",
      async () => {
        throw new Error("Unexpected evaluation");
      },
      savedReviewReason,
    );
  await expect(review({ ...scope, threadId: "different" })).rejects.toThrow(
    "Not found",
  );
  await store.acquire(scope, run.id, "concurrent");
  await expect(review()).rejects.toThrow("busy");
  await store.release(scope, run.id, "concurrent");
  await store.update(scope, run.id, (doc) => {
    doc.tasks[0].checkpoint!.calls[0].state = "uncertain";
  });
  await expect(review()).rejects.toThrow("settled");
  await store.update(scope, run.id, (doc) => {
    doc.tasks[0].checkpoint!.calls[0].state = "completed";
    doc.tasks[0].role = "developer";
  });
  await expect(review()).rejects.toThrow("researcher or operator");
  expect((await store.get(scope, run.id)).events).toHaveLength(1);
});

test("creative review requires the successful receipt for the operation assigned to that role", async () => {
  const { store, run, engine } = await savedReviewFixture("modelador");
  const toolName = "mcp__blender-local__create_scene";
  await store.update(scope, run.id, doc => {
    doc.tasks[0]!.requiredTools = [toolName];
    const call = doc.tasks[0]!.checkpoint!.calls[0]!;
    call.name = toolName;
    call.result = JSON.stringify({ error: "unavailable" });
  });
  const review = () => engine.reevaluateSavedEvidence(scope, run.id, "source", accepted, savedReviewReason);
  await expect(review()).rejects.toThrow("assigned Blender receipt");
  await store.update(scope, run.id, doc => {
    doc.tasks[0]!.checkpoint!.calls[0]!.result = JSON.stringify({ sceneId: crypto.randomUUID() });
  });
  const reviewed = await review();
  expect(reviewed.tasks[0]!.status).toBe("completed");
  expect(reviewed.tasks[0]!.checkpoint!.calls).toHaveLength(1);
});

test("another review version or changed receipt must not reuse an earlier rejection", async () => {
  const { store, run, engine } = await savedReviewFixture("operator");
  let calls = 0;
  const review = () =>
    engine.reevaluateSavedEvidence(
      scope,
      run.id,
      "source",
      async () => {
        calls++;
        return {
          accepted: false,
          feedback: "One claim still lacks a primary source.",
        };
      },
      savedReviewReason,
    );
  const first = await review();
  await store.update(scope, run.id, (doc) => {
    doc.tasks[0].savedEvidenceReview!.version = "earlier-version";
  });
  const second = await review();
  expect(second.tasks[0].savedEvidenceReview?.evidenceDigest).toBe(
    first.tasks[0].savedEvidenceReview?.evidenceDigest,
  );
  await store.update(scope, run.id, (doc) => {
    doc.tasks[0].checkpoint!.calls[0].result += " Extra saved bytes.";
  });
  const third = await review();
  expect(third.tasks[0].savedEvidenceReview?.evidenceDigest).not.toBe(
    first.tasks[0].savedEvidenceReview?.evidenceDigest,
  );
  expect(calls).toBe(3);
});

test("a failed review keeps the original rejection and is retryable from the saved checkpoint", async () => {
  const { store, run, engine } = await savedReviewFixture("researcher");
  const before = await store.get(scope, run.id);
  await expect(
    engine.reevaluateSavedEvidence(
      scope,
      run.id,
      "source",
      async () => {
        throw new Error("Evaluator unavailable");
      },
      savedReviewReason,
    ),
  ).rejects.toThrow("Evaluator unavailable");
  const interrupted = await store.get(scope, run.id);
  expect(interrupted.tasks).toEqual(before.tasks);
  expect(interrupted.events.at(-1)?.type).toBe("evaluation.interrupted");
  const recovered = await engine.reevaluateSavedEvidence(
    scope,
    run.id,
    "source",
    accepted,
    savedReviewReason,
  );
  expect(recovered.tasks[0].savedEvidenceReview?.previousVerdict).toEqual(
    priorEvidenceVerdict,
  );
  expect(recovered.tasks[0].checkpoint).toEqual(before.tasks[0].checkpoint);
});

test("file verification matches the workspace mount to the actual read receipt, retaining its full directory", () => {
  const contract: Task = {
    ...task("artifact", "operator"),
    acceptance: [],
    checks: [{ kind: "file_exists", path: "/workspace/team/clip.mp4" }],
  };
  const run = newWorkflow(scope, "check", { objective: "check", tasks: [contract] });
  const result = { text: "", evidence: [], artifacts: [] };
  function check(requested: string, returned: string, ok = true) {
    return checkAcceptance({
      ...run.tasks[0]!,
      checkpoint: { steps: 1, input: [], calls: [{
        name: "computer_read_file", id: "read", state: "completed", args: { path: requested },
        result: JSON.stringify({ ok, path: returned, bytes: 2345, truncated: true }),
      }] },
    }, result)?.accepted;
  }
  expect(check("team/clip.mp4", "team/clip.mp4")).toBe(true);
  for (const other of ["other/clip.mp4", "/workspace-other/team/clip.mp4", "/workspace/../team/clip.mp4",
    "team/../team/clip.mp4", "team/Clip.mp4", "C:/team/clip.mp4"]) {
    expect(check(other, other)).toBe(false);
    expect(check("team/clip.mp4", other)).toBe(false);
  }
  expect(check("team/clip.mp4", "team/clip.mp4", false)).toBe(false);
});

test("checks use recorded IDs, file reads and JSON, before any semantic review", async () => {
  const exact: Task = {
    ...task("receipt", "operator"),
    acceptance: [],
    checks: [
      { kind: "json_object" },
      { kind: "observed_id", tool: "fixture", field: "id", expected: "A1" },
      { kind: "file_exists", path: "test.txt" },
    ],
  };
  for (const scenario of [
    "verified",
    "semantic",
    "invalid_json",
    "invented_id",
    "failed_read",
  ]) {
    const contract =
      scenario === "semantic"
        ? { ...exact, acceptance: ["Explain the result"] }
        : exact;
    const { store, run, engine } = await setup([contract]);
    await store.update(scope, run.id, (doc) => {
      doc.createdAt = "2026-11-18T01:08:00.000Z";
      doc.timeZone = "America/Mexico_City";
    });
    let reviews = 0;
    const result = await engine.execute(
      scope,
      run.id,
      async ({ calendar, checkpoint }) => {
        expect(calendar?.localDate).toBe("2026-11-17");
        await checkpoint({
          steps: 1,
          input: [],
          calls: [
            {
              name: "fixture",
              id: "a",
              args: { id: "A1" },
              state: "completed",
              result: JSON.stringify({
                id: scenario === "invented_id" ? "B2" : "A1",
              }),
            },
            {
              name: "computer_read_file",
              id: "b",
              args: { path: "test.txt" },
              state: "completed",
              result: JSON.stringify({
                ok: scenario !== "failed_read",
                path: "test.txt",
                bytes: 8,
                truncated: true,
              }),
            },
          ],
        });
        return {
          text: scenario === "invalid_json" ? "[]" : '{"id":"A1"}',
          evidence: ["model prose"],
          artifacts: ["invented"],
        };
      },
      async (_task, _outcome, _signal, context) => {
        expect(context?.calendar?.localDate).toBe("2026-11-17");
        reviews++;
        return accepted();
      },
    );
    expect(result.status).toBe(
      ["verified", "semantic"].includes(scenario) ? "completed" : "failed",
    );
    expect(reviews).toBe(scenario === "semantic" ? 1 : 0);
    if (scenario === "verified")
      expect(result.tasks[0].outcome?.artifacts).toEqual(["test.txt"]);
  }
});

test("terminal workflow state commits before releasing its asynchronous database lease", async () => {
  const { store, run, engine } = await setup([task("a")]);
  const update = store.update.bind(store);
  store.update = async (...args) => {
    await delay(2);
    return update(...args);
  };
  const result = await engine.execute(
    scope,
    run.id,
    async () => ({
      text: "Observed result",
      evidence: ["actual observation"],
      artifacts: [],
    }),
    async () => ({ accepted: true, feedback: "accepted" }),
  );
  expect(result.status).toBe("completed");
  expect((await store.get(scope, run.id)).status).toBe("completed");
});

test("DAG rejects duplicate ids, cycles, unknown dependencies and private predecessors of public research", () => {
  for (const tasks of [
    [task("a"), task("a")],
    [task("a", "memory", ["b"]), task("b", "memory", ["a"])],
    [task("a", "memory", ["missing"])],
    [task("a"), task("r", "researcher", ["a"])],
  ])
    expect(planSchema.safeParse({ objective: "x", tasks }).success).toBe(false);
});
test("model routing preserves all agreed roles and reasoning settings", () => {
  expect(agentModels.architect.model).toBe(gemini4Enabled ? "gemini-4-carbon" : openDuetModels.astra);
  expect(agentModels.visual.model).toBe(gemini4Enabled ? "gemini-4-neon" : "gpt-6.1-terra");
  expect(agentModels.memory.model).toBe(gemini4Enabled ? "gemini-4-hydrogen" : "gpt-6-luna");
  expect(agentModels.researcher.model).toBe("gemini-4-argon");
  expect(agentModels.developer.effort).toBe("high");
  expect(agentModels.orchestrator.effort).toBe("medium");
});

test("retrying an interrupted evaluation reuses the scene and does not repeat the specialist", async () => {
  const { engine, run } = await setup([task("stage", "modelador")]);
  let creations = 0;
  const runner: Runner = async ({ checkpoint }) => {
    creations++;
    await checkpoint({ input: [], steps: 1, final: JSON.stringify(outcome), calls: [
      { id: "scene", name: "create_scene", args: {}, state: "completed", result: "saved" },
    ] });
    return outcome;
  };
  const failed = await engine.execute(scope, run.id, runner, async () => {
    throw new Error("Vertex model response was incomplete (MAX_TOKENS).");
  });
  expect(failed.status).toBe("failed");
  const recovered = await engine.execute(scope, run.id, runner, accepted, undefined, ["stage"]);
  expect(recovered.status).toBe("completed");
  expect(creations).toBe(1);
  expect(recovered.tasks[0]!.checkpoint).toEqual(failed.tasks[0]!.checkpoint);
});

test("retrying a geospatial evaluator outage uses the saved specialist outcome", async () => {
  const { engine, run } = await setup([task("route", "geospatial")]);
  let executions = 0;
  const runner: Runner = async ({ checkpoint }) => {
    executions++;
    await checkpoint({ input: [], steps: 1, final: JSON.stringify(outcome), calls: [
      { id: "route", name: "compute_route_with_traffic", args: {}, state: "completed", result: "saved" },
    ] });
    return outcome;
  };
  const failed = await engine.execute(scope, run.id, runner, async () => {
    throw new GeospatialModelUnavailable("evaluator");
  });
  expect(failed.status).toBe("failed");
  expect(failed.tasks[0]?.outcome).toEqual(outcome);
  expect(workflowProgressResult(failed).delivery).toEqual({
    phase: "failed", text: GEOSPATIAL_EVALUATION_UNAVAILABLE,
  });
  const recovered = await engine.execute(scope, run.id, runner, async (submitted, saved) => {
    expect(submitted.id).toBe("route");
    expect(saved).toEqual(outcome);
    return { accepted: true, feedback: "Confirmed", model: "gpt-6.2-astra" };
  }, undefined, ["route"]);
  expect(recovered.status).toBe("completed");
  expect(recovered.tasks[0]?.verdict?.model).toBe("gpt-6.2-astra");
  expect(executions).toBe(1);
});

test("explicit failed-task retry preserves five completed tasks and the same workflow history", async () => {
  const completedIds = ["one", "two", "three", "four", "five"];
  const { store, run, engine } = await setup([
    ...completedIds.map((id) => task(id)),
    task("audit", "auditor", completedIds),
  ]);
  const starts: string[] = [];
  let fail = true;
  const runner: Runner = async ({ task }) => {
    starts.push(task.id);
    if (task.id === "audit" && fail)
      throw new Error("Synthetic provider failure");
    return { ...outcome, text: task.id };
  };
  const failed = await engine.execute(scope, run.id, runner, accepted);
  expect(failed.status).toBe("failed");
  const preserved = structuredClone(
    failed.tasks.filter((task) => task.status === "completed"),
  );
  await engine.execute(scope, run.id, runner, accepted);
  expect(starts).toHaveLength(6);
  fail = false;
  const recovered = await engine.execute(
    scope,
    run.id,
    runner,
    accepted,
    undefined,
    ["audit"],
  );
  expect(recovered.status).toBe("completed");
  expect(recovered.id).toBe(failed.id);
  expect(recovered.sourceRunId).toBe(failed.sourceRunId);
  expect(
    recovered.tasks.filter((task) => completedIds.includes(task.id)),
  ).toEqual(preserved);
  expect(recovered.events.slice(0, failed.events.length)).toEqual(
    failed.events,
  );
  expect(
    recovered.events
      .filter((event) => event.type === "task.retry_requested")
      .map((event) => event.taskId),
  ).toEqual(["audit"]);
  expect(starts.filter((id) => id === "audit")).toHaveLength(2);
  expect(starts.filter((id) => completedIds.includes(id))).toHaveLength(5);
  await expect(
    engine.execute(
      { ...scope, ownerId: "other" },
      run.id,
      runner,
      accepted,
      undefined,
      ["audit"],
    ),
  ).rejects.toThrow();
  expect((await store.get(scope, run.id)).status).toBe("completed");
});

test("a missing workspace folder is a settled read and the specialist can use the canonical path", async () => {
  const { run, engine } = await setup([task("locate", "operator")]);
  const paths: unknown[] = [];
  const runner = createAgentRunner({
    ...scope,
    research: async () => ({ text: "unused" }),
    tools: async () => [{
      definition: {
        name: "computer_list_files",
        description: "Synthetic directory lookup",
        parameters: { type: "object" },
      },
      execute: async ({ path }) => {
        paths.push(path);
        if (path === "PROJECTS/Influencer")
          throw new WorkspaceNotFoundError("Provider message");
        return { ok: true, path };
      },
    }],
    call: async (_model, _effort, body) => {
      const input = body.input as Record<string, unknown>[];
      if (paths.length === 2) return response(JSON.stringify(outcome));
      if (paths.length === 1) {
        expect(JSON.parse(String(input.find(item => item.call_id === "missing" &&
          item.type === "function_call_output")?.output))).toMatchObject({ ok: false, code: "not_found" });
      }
      return {
        status: "completed",
        output: [{
          type: "function_call",
          call_id: paths.length === 0 ? "missing" : "canonical",
          name: "computer_list_files",
          arguments: JSON.stringify({ path: paths.length === 0 ? "PROJECTS/Influencer" : "Influencer" }),
        }],
      };
    },
  });
  const result = await engine.execute(scope, run.id, runner, accepted);
  expect(result.status).toBe("completed");
  expect(paths).toEqual(["PROJECTS/Influencer", "Influencer"]);
  expect(result.tasks[0]?.checkpoint?.calls.map(call => call.state)).toEqual(["completed", "completed"]);
});

test("explicit provider retry reuses completed tool observations without replaying the tool", async () => {
  const { run, engine } = await setup([task("partial", "developer")]);
  let calls = 0,
    reads = 0;
  const runner = createAgentRunner({
    ...scope,
    research: async () => ({ text: "unused" }),
    tools: async () => [
      {
        definition: {
          name: "computer_read_file",
          description: "Synthetic read",
          parameters: { type: "object" },
        },
        execute: async () => {
          reads++;
          return "saved observation";
        },
      },
    ],
    call: async (_model, _effort, body) => {
      calls++;
      if (calls === 1)
        return {
          status: "completed",
          output: [
            {
              type: "function_call",
              call_id: "read-once",
              name: "computer_read_file",
              arguments: "{}",
            },
          ],
        };
      if (calls === 2) throw new Error("Synthetic provider failure after tool");
      expect(JSON.stringify(body.input)).toContain("saved observation");
      return response(JSON.stringify(outcome));
    },
  });
  const failed = await engine.execute(scope, run.id, runner, accepted);
  expect(failed.status).toBe("failed");
  expect(failed.tasks[0]?.checkpoint?.calls[0]?.state).toBe("completed");
  const recovered = await engine.execute(
    scope,
    run.id,
    runner,
    accepted,
    undefined,
    ["partial"],
  );
  expect(recovered.status).toBe("completed");
  expect(reads).toBe(1);
  expect(calls).toBe(3);
});

test("Guion finishes an old eight-step checkpoint with no more model-directed reads", async () => {
  const { store, run, engine } = await setup([
    task("research", "researcher"),
    task("script", "guionista", ["research"]),
  ]);
  const researchOutcome = { ...outcome, text: "Previously accepted original research" };
  await store.update(scope, run.id, (doc) => {
    doc.status = "failed";
    Object.assign(doc.tasks[0]!, { status: "completed", outcome: researchOutcome });
    Object.assign(doc.tasks[1]!, {
      status: "failed",
      checkpoint: {
        steps: 8,
        input: [
          { role: "user", content: researchOutcome.text },
          { type: "function_call", name: "computer_read_file", call_id: "last-read", arguments: "{}" },
        ],
        calls: [{ id: "last-read", name: "computer_read_file", args: {}, state: "pending" }],
      } satisfies Checkpoint,
    });
  });
  const reads: string[] = [];
  const runner = createAgentRunner({
    ...scope,
    research: async () => { throw new Error("Do not repeat the research"); },
    tools: async () => [{
      definition: { name: "computer_read_file", description: "Read", parameters: { type: "object" } },
      execute: async () => { reads.push("last-read"); return "Saved reference for the script"; },
    }],
    call: async (_model, _effort, body) => {
      expect(body.tools).toEqual([]);
      expect(body.instructions).toContain("final writing step");
      expect(JSON.stringify(body.input)).toContain(researchOutcome.text);
      expect(JSON.stringify(body.input)).toContain("Saved reference for the script");
      return response(JSON.stringify(outcome));
    },
  });
  const result = await engine.execute(scope, run.id, runner, accepted, undefined, ["script"]);
  expect(result.status).toBe("completed");
  expect(result.tasks[0]?.outcome).toEqual(researchOutcome);
  expect(result.tasks[1]?.checkpoint?.steps).toBe(9);
  expect(result.tasks[1]?.checkpoint?.calls.map(call => call.state)).toEqual(["completed"]);
  expect(reads).toEqual(["last-read"]);
});

test("input admission failure remains terminal with a repair reason and intact observations", async () => {
  const { store, run, engine } = await setup([
    task("media", "animador"),
    task("site", "programador", ["media"]),
  ]);
  const saved: Checkpoint = {
    steps: 16,
    input: [
      {
        type: "function_call_output",
        call_id: "saved-status",
        output: "completed job synthetic",
      },
    ],
    calls: [
      {
        id: "saved-status",
        name: "mcp__higgsfield__job_status",
        args: { id: "synthetic" },
        state: "completed",
        result: "completed job synthetic",
      },
    ],
  };
  await store.update(scope, run.id, (doc) => {
    doc.tasks[0]!.checkpoint = structuredClone(saved);
  });
  let modelAttempts = 0;
  const runner = createAgentRunner({
    ...scope,
    research: async () => ({ text: "unused" }),
    tools: async () => [],
    call: async () => {
      modelAttempts++;
      throw new ModelInputBudgetError(40001, 35904);
    },
  });
  const failed = await engine.execute(scope, run.id, runner, accepted);
  expect(failed.status).toBe("failed");
  expect(failed.tasks[0]!.reason).toContain(
    "40001 tokens estimados; límite 35904",
  );
  expect(failed.tasks[0]!.reason).toContain("antes de reintentar");
  expect(failed.tasks[0]!.checkpoint).toEqual(saved);
  expect(failed.tasks[1]!.status).toBe("pending");
  expect(modelAttempts).toBe(1);
  const unchanged = await engine.execute(scope, run.id, runner, accepted);
  expect(unchanged.status).toBe("failed");
  expect(modelAttempts).toBe(1);
});

test("failed-task retry refuses cancellation, foreign IDs, completed results and uncertain actions", async () => {
  const { run } = await setup([task("failed", "auditor")]);
  run.status = "failed";
  run.tasks[0]!.status = "failed";
  expect(() => validateFailedTaskRetry(run, ["failed"])).not.toThrow();
  expect(() => validateFailedTaskRetry(run, ["foreign"])).toThrow();
  expect(() => validateFailedTaskRetry(run, ["failed", "failed"])).toThrow();
  for (const status of [
    "completed",
    "cancelled",
    "running",
    "waiting",
  ] as const)
    expect(() =>
      validateFailedTaskRetry({ ...run, status }, ["failed"]),
    ).toThrow();
  for (const state of ["executing", "uncertain", "waiting"] as const) {
    const candidate = structuredClone(run);
    candidate.tasks[0]!.checkpoint = {
      input: [],
      steps: 1,
      calls: [{ id: "unsafe", name: "computer_write_file", args: {}, state }],
    };
    expect(() => validateFailedTaskRetry(candidate, ["failed"])).toThrow();
  }
  for (const changes of [
    { outcome },
    { verdict: { accepted: false, feedback: "Rejected" } },
    { checkpoint: { input: [], calls: [], steps: 16 } },
  ]) {
    const candidate = structuredClone(run);
    Object.assign(candidate.tasks[0]!, changes);
    expect(() => validateFailedTaskRetry(candidate, ["failed"])).toThrow();
  }
});
test("QA receives Testing's recorded exit and output after Testing is accepted", async () => {
  const { run, engine } = await setup([
    task("run-tests", "testing"),
    task("review-tests", "software_qa", ["run-tests"]),
  ]);
  expect(agentModels.testing).toEqual({ model: "gemini-4-neon", effort: "high" });
  expect(agentModels.software_qa).toEqual({ model: "gemini-4-neon", effort: "medium" });
  expect(roleAllowsTool("testing", "computer_run_command")).toBe(true);
  expect(roleAllowsTool("software_qa", "computer_run_command")).toBe(false);
  const receipt = {
    callId: "actual-command",
    state: "completed",
    exitCode: 1,
    timedOut: false,
    truncated: false,
    stdout: { text: "1 passed, 1 failed", truncated: false },
    stderr: { text: "AssertionError on empty input", truncated: false },
  };
  let tested = false;
  let reviewed = false;
  const result = await engine.execute(
    scope,
    run.id,
    async ({ task, dependencies, checkpoint }) => {
      if (task.role === "testing") {
        await checkpoint({
          input: [],
          steps: 1,
          calls: [{
            id: receipt.callId,
            name: "computer_run_command",
            args: {},
            state: "completed",
            result: JSON.stringify({
              exitCode: receipt.exitCode,
              stdout: receipt.stdout.text,
              stderr: receipt.stderr.text,
              timedOut: false,
              truncated: false,
            }),
          }],
        });
        return { ...outcome, text: "One test failed" };
      }
      expect(tested).toBe(true);
      expect(dependencies[0]?.testingExecution?.receipts).toEqual([receipt]);
      reviewed = true;
      return { ...outcome, text: "Block release pending the empty input fix" };
    },
    async (task, _result, _signal, context) => {
      if (task.role === "testing") tested = true;
      else expect(context?.completedDependencies[0]?.testingExecution?.receipts).toEqual([receipt]);
      return accepted();
    },
  );
  expect(reviewed).toBe(true);
  expect(result.status).toBe("completed");
});

test("independent tasks run concurrently, dependents receive accepted results only", async () => {
  const { store, run, engine } = await setup([
    task("a"),
    task("b"),
    task("c", "developer", ["a", "b"]),
  ]);
  let active = 0,
    max = 0;
  const finished: string[] = [];
  const result = await engine.execute(
    scope,
    run.id,
    async (input) => {
      active++;
      max = Math.max(max, active);
      if (input.task.id === "c") {
        expect(finished.sort()).toEqual(["a", "b"]);
        expect(input.dependencies).toHaveLength(2);
      }
      await delay(5);
      active--;
      finished.push(input.task.id);
      return outcome;
    },
    async (task, _outcome, _signal, context) => {
      expect(context?.completedDependencies.map((dep) => dep.id)).toEqual(
        task.dependsOn,
      );
      for (const dep of context?.completedDependencies ?? []) {
        expect(dep.status).toBe("completed");
        expect(dep.verdict?.accepted).toBe(true);
        expect(dep.outcome).toEqual(outcome);
      }
      return accepted();
    },
  );
  expect(max).toBe(2);
  expect(result.status).toBe("completed");
  expect(
    result.events.filter((e) => e.type === "evaluation.accepted"),
  ).toHaveLength(3);
  expect(
    (await store.get(scope, run.id)).tasks.every(
      (t) => t.status === "completed",
    ),
  ).toBe(true);
});
test("shared computer serializes independent computer tasks", async () => {
  const { run, engine } = await setup([
    task("a", "developer"),
    task("b", "visual"),
  ]);
  let active = 0,
    max = 0;
  await engine.execute(
    scope,
    run.id,
    async ({ withComputer }) => {
      await withComputer!(false, async () => {
        active++;
        max = Math.max(max, active);
        await delay(5);
        active--;
      });
      return outcome;
    },
    accepted,
  );
  expect(max).toBe(1);
});
test("independent work can finish while another workflow owns the computer", async () => {
  const { store, run, engine } = await setup([
    task("screen", "visual"),
    task("text", "memory"),
  ]);
  await store.acquireComputer(scope, "external");
  const order: string[] = [];
  const result = await engine.execute(
    scope,
    run.id,
    async ({ task, withComputer }) => {
      if (task.id === "text") {
        order.push(task.id);
        await store.releaseComputer(scope, "external");
      } else await withComputer!(true, async () => { order.push(task.id); });
      return outcome;
    },
    accepted,
  );
  expect(result.status).toBe("completed");
  expect(order).toEqual(["text", "screen"]);
});

test("shared computer also serializes two workflows", async () => {
  const { store, run, engine } = await setup([task("a", "developer")]);
  const second = await store.create(scope, "second", "run2", {
    objective: "other",
    tasks: [task("b", "operator")],
  });
  let active = 0,
    max = 0;
  const runner: Runner = async ({ withComputer }) => {
    await withComputer!(true, async () => {
      active++;
      max = Math.max(max, active);
      await delay(10);
      active--;
    });
    return outcome;
  };
  await Promise.all([
    engine.execute(scope, run.id, runner, accepted),
    engine.execute(scope, second.id, runner, accepted),
  ]);
  expect(max).toBe(1);
});
test("a focused sequence keeps its window but releases it before the evaluator reads evidence", async () => {
  const { store, run, engine } = await setup([task("screen", "visual")]);
  const order: string[] = [];
  const result = await engine.execute(scope, run.id, async ({ withComputer }) => {
    await withComputer!(true, async () => { order.push("focus"); });
    expect(await store.acquireComputer(scope, "other")).toBe(false);
    await withComputer!(true, async () => { order.push("input"); });
    return outcome;
  }, async () => {
    expect(await store.acquireComputer(scope, "other")).toBe(true);
    await store.releaseComputer(scope, "other");
    order.push("review");
    return accepted();
  });
  expect(order).toEqual(["focus", "input", "review"]);
  expect(result.status).toBe("completed");
});

test("an isolated desktop operation releases its lease while its specialist still reasons", async () => {
  const { store, run, engine } = await setup([task("model", "modelador")]);
  await engine.execute(scope, run.id, async ({ withComputer }) => {
    await withComputer!(false, async () => {
      expect(await store.acquireComputer(scope, "independent")).toBe(false);
    });
    expect(await store.acquireComputer(scope, "independent")).toBe(true);
    await store.releaseComputer(scope, "independent");
    return outcome;
  }, accepted);
});

test("duplicate requests and concurrent dispatch never repeat completed work", async () => {
  const { store, run, engine } = await setup([task("a")]);
  let calls = 0;
  const duplicate = await store.create(scope, "request", "run", {
    objective: "Example",
    tasks: [task("a")],
  });
  expect(duplicate.id).toBe(run.id);
  const runner = async () => {
    calls++;
    await delay(10);
    return outcome;
  };
  await Promise.all([
    engine.execute(scope, run.id, runner, accepted),
    engine.execute(scope, run.id, runner, accepted),
  ]);
  await engine.execute(scope, run.id, runner, accepted);
  expect(calls).toBe(1);
});
test("failed prerequisite blocks dependents", async () => {
  const { run, engine } = await setup([task("a"), task("b", "memory", ["a"])]);
  const calls: string[] = [];
  const result = await engine.execute(
    scope,
    run.id,
    async ({ task }) => {
      calls.push(task.id);
      throw new Error("provider secret");
    },
    accepted,
  );
  expect(result.status).toBe("failed");
  expect(calls).toEqual(["a"]);
  expect(JSON.stringify(result)).not.toContain("provider secret");
});
test("rejected evaluation allows one bounded correction with feedback", async () => {
  const { run, engine } = await setup([task("a")]);
  let calls = 0;
  const result = await engine.execute(
    scope,
    run.id,
    async ({ task }) => {
      calls++;
      if (calls === 2) expect(task.reason).toBe("Missing evidence");
      return outcome;
    },
    async () => ({ accepted: false, feedback: "Missing evidence" }),
  );
  expect(calls).toBe(2);
  expect(result.status).toBe("failed");
});
for (const acceptCorrection of [true, false]) {
  test(`geospatial correction preserves observations and ${acceptCorrection ? "completes" : "stops after two rejections"} without paying for a repeated query`, async () => {
    const { store, run, engine } = await setup([task("geo", "geospatial")]);
    const name = "mcp__google-maps__lookup_weather";
    let modelCalls = 0;
    let toolCalls = 0;
    let evaluations = 0;
    const runner = createAgentRunner({
      ownerId: scope.ownerId,
      botId: scope.botId,
      research: async () => ({ text: "unused" }),
      tools: async () => [
        {
          definition: {
            name,
            description: "Synthetic weather",
            parameters: { type: "object" },
          },
          execute: async () => {
            toolCalls++;
            return '{"temperature":21,"observedAt":"synthetic-observation"}';
          },
        },
      ],
      call: async (_model, _effort, body) => {
        modelCalls++;
        if (modelCalls === 3) {
          expect(JSON.stringify(body.input)).toContain("Missing units");
          expect(JSON.stringify(body.input)).toContain("synthetic-observation");
        }
        if (modelCalls % 2 === 1)
          return {
            status: "completed",
            output: [
              {
                type: "function_call",
                call_id: `weather-${modelCalls}`,
                name,
                // Key order must not turn the same query into another API call.
                arguments:
                  modelCalls === 3
                    ? '{"location":{"longitude":-100.39,"latitude":20.59},"units":"METRIC"}'
                    : '{"units":"METRIC","location":{"latitude":20.59,"longitude":-100.39}}',
              },
            ],
          };
        return response(JSON.stringify(outcome));
      },
    });
    const result = await engine.execute(scope, run.id, runner, async () => ({
      accepted: ++evaluations === 2 && acceptCorrection,
      feedback: "Missing units",
    }));
    expect(result.status).toBe(acceptCorrection ? "completed" : "failed");
    expect(result.tasks[0]!.attempt).toBe(2);
    expect(evaluations).toBe(2);
    expect(modelCalls).toBe(4);
    expect(toolCalls).toBe(1);
    expect(result.tasks[0]!.checkpoint!.calls[1]!.reusedFromCallId).toBe(
      "weather-1",
    );
    expect(result.tasks[0]!.checkpoint!.calls[1]!.result).toBe(
      result.tasks[0]!.checkpoint!.calls[0]!.result,
    );
    await engine.execute(scope, run.id, runner, accepted);
    expect(modelCalls).toBe(4);
    // A fresh user request gets a fresh observation, even with identical arguments.
    const fresh = await store.create(scope, "new-user-query", "run-new", {
      objective: "New weather request",
      tasks: [task("geo", "geospatial")],
    });
    expect(
      (await engine.execute(scope, fresh.id, runner, accepted)).status,
    ).toBe("completed");
    expect(toolCalls).toBe(2);
  });
}

for (const role of roles) {
  test(`a paused ${role} correction resumes its second attempt without reviewing the rejected result`, async () => {
    const { run, engine } = await setup([task("cloud", role)]);
    let calls = 0;
    let reviews = 0;
    const runner: Runner = async ({ task: current, checkpoint }) => {
      calls++;
      if (calls === 1) {
        await checkpoint({
          input: [{ role: "user", content: "Original task" }],
          calls: [
            {
              id: "observed",
              name: "geo",
              args: {},
              state: "completed",
              result: "real observation",
            },
          ],
          steps: 2,
          final: JSON.stringify(outcome),
        });
        return outcome;
      }
      expect(current.attempt).toBe(2);
      expect(current.outcome).toBeUndefined();
      expect(current.checkpoint?.final).toBeUndefined();
      expect(current.checkpoint?.calls[0]?.result).toBe("real observation");
      if (calls === 2) throw new WorkflowWaiting("Model quota busy");
      return outcome;
    };
    const evaluate = async () => ({
      accepted: ++reviews === 2,
      feedback: "Correct units",
    });
    expect((await engine.execute(scope, run.id, runner, evaluate)).status).toBe(
      "waiting",
    );
    expect(reviews).toBe(1);
    const resumed = await engine.execute(scope, run.id, runner, evaluate);
    expect(resumed.status).toBe("completed");
    expect(resumed.tasks[0]!.attempt).toBe(2);
    expect(calls).toBe(3);
    expect(reviews).toBe(2);
  });
}

const recommendation = {
  canProceed: true,
  hypothesis: "The fixture does not cover both requests.",
  nextStep: "Exercise the two requests with a shared fixture.",
  verification: "Run the existing concurrency assertion.",
};

test("a rejected programming correction gets one Foundry consultation and an independently evaluated final attempt", async () => {
  const { run, store } = await setup([task("code", "developer")]);
  const oldBase = process.env.OPENAI_BASE_URL;
  process.env.OPENAI_BASE_URL = "https://programming-consultant.example.test/openai/v1";
  let requests = 0;
  let reviews = 0;
  try {
    const request = (async (url, init) => {
      requests++;
      expect(reviews).toBe(2);
      expect((await store.get(scope, run.id)).tasks[0]?.consultation?.status).toBe("requested");
      expect(String(url)).toBe("https://programming-consultant.example.test/openai/v1/responses");
      const body = JSON.parse(String(init?.body));
      expect(body.model).toBe("gpt-6.2-astra");
      expect(body.store).toBe(false);
      expect(body.tools).toBeUndefined();
      expect(JSON.parse(body.input)).toMatchObject({
        previousRejection: "Review 1",
        correctionRejection: "Review 2",
        commandOutcomes: [{ exitCode: 1, timedOut: false }],
      });
      expect(body.input).not.toContain("private command argument");
      expect(body.input).not.toContain("raw test output");
      return Response.json(response(JSON.stringify(recommendation)));
    }) as typeof fetch;
    const engine = createWorkflowEngine(store, createProgrammingConsultant("synthetic", request));
    const runner: Runner = async ({ task: current, checkpoint }) => {
      if (current.attempt === 3) {
        const message = JSON.parse(String(current.checkpoint?.input.at(-1)?.content));
        expect(message.consultantRecommendation).toEqual(recommendation);
        expect(current.checkpoint?.calls[0]?.id).toBe("test-observation");
      }
      await checkpoint({
        input: current.checkpoint?.input ?? [{ role: "user", content: "Original task" }],
        calls: [{
          id: "test-observation",
          name: "computer_run_command",
          args: { command: "private command argument" },
          state: "completed",
          result: '{"exitCode":1,"stdout":"raw test output"}',
        }],
        steps: 1,
        final: JSON.stringify(outcome),
      });
      return outcome;
    };
    const result = await engine.execute(scope, run.id, runner, async () => {
      reviews++;
      return { accepted: reviews === 3, feedback: `Review ${reviews}` };
    });
    expect(result.status).toBe("completed");
    expect(result.tasks[0]?.attempt).toBe(3);
    expect(result.tasks[0]?.verdict?.accepted).toBe(true);
    expect(workflowProgressResult(result).tasks[0]?.consultation).toEqual({
      model: "gpt-6.2-astra",
      status: "completed",
    });
    expect(requests).toBe(1);
  } finally {
    if (oldBase === undefined) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = oldBase;
  }
});

test.each([
  ["developer", 1, "completed", 1, 0],
  ["testing", 2, "completed", 2, 0],
  ["programador", 0, "failed", 2, 0],
  ["operator", 0, "failed", 2, 0],
  ["software_qa", 0, "failed", 3, 1],
] as const)("consultation limits for %s when evaluation accepts attempt %i", async (
  role, passAttempt, expectedStatus, expectedAttempts, expectedConsultations,
) => {
  const { run, store } = await setup([task("task", role)]);
  let calls = 0;
  const engine = createWorkflowEngine(store, async () => {
    calls++;
    return recommendation;
  });
  const result = await engine.execute(scope, run.id, async () => outcome, async (current) => ({
    accepted: current.attempt === passAttempt,
    feedback: "Independent review",
  }));
  expect(result.status).toBe(expectedStatus);
  expect(result.tasks[0]?.attempt).toBe(expectedAttempts);
  expect(calls).toBe(expectedConsultations);
});

test("interrupting a reserved consultation never dispatches it again after resuming", async () => {
  const { run, store } = await setup([task("code", "developer")]);
  const controller = new AbortController();
  let calls = 0;
  const consult = async () => {
    calls++;
    controller.abort();
    return recommendation;
  };
  const runner = async () => outcome;
  const reject = async () => ({ accepted: false, feedback: "Independent rejection" });
  const waiting = await createWorkflowEngine(store, consult).execute(scope, run.id, runner, reject, controller.signal);
  expect(waiting.status).toBe("waiting");
  expect(waiting.tasks[0]?.consultation?.status).toBe("requested");
  const resumed = await createWorkflowEngine(store, consult).execute(scope, run.id, runner, reject);
  expect(resumed.status).toBe("failed");
  expect(resumed.tasks[0]?.consultation?.status).toBe("unavailable");
  expect(resumed.tasks[0]?.attempt).toBe(2);
  expect(calls).toBe(1);
});

test("an incomplete Foundry consultation stops without a second generation", async () => {
  const { run, store } = await setup([task("code", "architect")]);
  const oldBase = process.env.OPENAI_BASE_URL;
  process.env.OPENAI_BASE_URL = "https://incomplete-consultant.example.test/openai/v1";
  let requests = 0;
  try {
    const request = (async (url, init) => {
      requests++;
      expect(String(url)).toBe("https://incomplete-consultant.example.test/openai/v1/responses");
      expect(init?.method).toBe("POST");
      return Response.json({
        status: "incomplete",
        incomplete_details: { reason: "max_output_tokens" },
      });
    }) as typeof fetch;
    const engine = createWorkflowEngine(store, createProgrammingConsultant("synthetic", request));
    const result = await engine.execute(scope, run.id, async () => outcome, async () => ({
      accepted: false,
      feedback: "Independent rejection",
    }));
    expect(result.status).toBe("failed");
    expect(result.tasks[0]?.attempt).toBe(2);
    expect(result.tasks[0]?.consultation?.status).toBe("unavailable");
    expect(requests).toBe(1);
  } finally {
    if (oldBase === undefined) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = oldBase;
  }
});

for (const acceptCorrection of [true, false]) {
  test(`Azure evidence survives rejection and ${acceptCorrection ? "is accepted" : "remains rejected"} without repeating a mutation`, async () => {
    const { run, engine } = await setup([task("azure", "azure")]);
    let modelCalls = 0;
    let mutations = 0;
    let evaluations = 0;
    const observed = JSON.stringify({
      complete: true,
      createdVerified: true,
      deletedVerified: true,
      nonce: "synthetic",
    });
    const runner = createAgentRunner({
      ownerId: scope.ownerId,
      botId: scope.botId,
      research: async () => ({ text: "unused" }),
      tools: async () => [
        {
          definition: {
            name: "azure_test_resource_group",
            description: "Synthetic mutation",
            parameters: { type: "object" },
          },
          execute: async () => {
            mutations++;
            return observed;
          },
        },
      ],
      call: async (_model, _effort, body) => {
        modelCalls++;
        if (modelCalls === 3) {
          expect(JSON.stringify(body.input)).toContain("synthetic");
          expect(JSON.stringify(body.input)).toContain(
            "Report the observed deletion",
          );
        }
        if (modelCalls % 2)
          return {
            status: "completed",
            output: [
              {
                type: "function_call",
                call_id: `azure-${modelCalls}`,
                name: "azure_test_resource_group",
                arguments: "{}",
              },
            ],
          };
        return response(JSON.stringify(outcome));
      },
    });
    const result = await engine.execute(
      scope,
      run.id,
      runner,
      async (current) => {
        evaluations++;
        expect(current.checkpoint?.calls[0]?.result).toBe(observed);
        return {
          accepted: evaluations === 2 && acceptCorrection,
          feedback: "Report the observed deletion",
        };
      },
    );
    expect(result.status).toBe(acceptCorrection ? "completed" : "failed");
    expect(result.tasks[0]?.attempt).toBe(2);
    expect(mutations).toBe(1);
    expect(result.tasks[0]?.checkpoint?.calls[1]?.reusedFromCallId).toBe(
      "azure-1",
    );
    expect(publicWorkflow(result).tasks[0]?.pendingAction).toEqual([]);
  });
}

test("complete Azure evidence reaches evaluation without truncating final checks or granting extra tools", async () => {
  const saved = JSON.stringify({
    report: { observations: "x".repeat(6500), deletedVerified: true },
  });
  const evaluate = createEvaluator(
    async (_model, _effort, body) => {
      const input = JSON.parse(String(body.input));
      expect(input.observedToolResults[0].result).toBe(saved);
      expect(input.acceptance).toEqual([
        "Only azure_read_test_evidence; no new Azure calls",
      ]);
      expect(String(body.instructions)).toContain(
        "still enforce that restriction",
      );
      return response(
        JSON.stringify({ accepted: true, feedback: "Synthetic evaluation" }),
      );
    },
    scope.ownerId,
    scope.botId,
  );
  await evaluate(
    {
      ...task("saved", "azure"),
      status: "reviewing",
      attempt: 1,
      acceptance: ["Only azure_read_test_evidence; no new Azure calls"],
      checkpoint: {
        input: [],
        steps: 2,
        calls: [
          {
            id: "saved",
            name: "azure_read_test_evidence",
            args: {},
            state: "completed",
            result: saved,
          },
        ],
      },
    },
    outcome,
    new AbortController().signal,
  );
});

test("resume preserves completed tasks and continues an approved checkpoint", async () => {
  const { store, run, engine } = await setup([
    task("a"),
    task("b", "operator", ["a"]),
  ]);
  const calls: string[] = [];
  await engine.execute(
    scope,
    run.id,
    async ({ task, checkpoint }) => {
      calls.push(task.id);
      if (task.id === "b") {
        await checkpoint({
          input: [],
          steps: 1,
          calls: [
            {
              id: "call",
              name: "computer_run_command",
              args: { command: "echo test" },
              state: "waiting",
            },
          ],
        });
        throw new WorkflowWaiting("Approval required");
      }
      return outcome;
    },
    accepted,
  );
  await store.update(scope, run.id, (doc) => {
    doc.tasks[1].checkpoint!.calls[0].state = "completed";
  });
  const result = await createWorkflowEngine(store).execute(
    scope,
    run.id,
    async ({ task }) => {
      calls.push(task.id);
      return outcome;
    },
    accepted,
  );
  expect(result.status).toBe("completed");
  expect(calls).toEqual(["a", "b", "b"]);
});
test("crashed tool execution is marked uncertain and never replayed", async () => {
  const { store, run, engine } = await setup([task("a", "operator")]);
  await store.update(scope, run.id, (doc) => {
    doc.status = "running";
    doc.tasks[0].status = "running";
    doc.tasks[0].checkpoint = {
      input: [],
      steps: 1,
      calls: [
        { id: "c", name: "computer_run_command", args: {}, state: "executing" },
      ],
    };
  });
  let calls = 0;
  const result = await engine.execute(
    scope,
    run.id,
    async () => {
      calls++;
      return outcome;
    },
    accepted,
  );
  expect(calls).toBe(0);
  expect(result.status).toBe("waiting");
  expect(result.tasks[0].checkpoint?.calls[0].state).toBe("uncertain");
});
test("different owner, bot or conversation cannot read or run a workflow", async () => {
  const { run, engine } = await setup([task("a")]);
  for (const changed of [
    { ownerId: "eve" },
    { threadId: "other" },
    { botId: "other" },
  ])
    await expect(
      engine.execute(
        { ...scope, ...changed },
        run.id,
        async () => outcome,
        accepted,
      ),
    ).rejects.toThrow();
});
test("cancellation persists and late results cannot resurrect a workflow", async () => {
  const { store, run, engine } = await setup([
    task("a"),
    task("b", "memory", ["a"]),
  ]);
  const result = await engine.execute(
    scope,
    run.id,
    async () => {
      await engine.cancel(scope, run.id);
      return outcome;
    },
    accepted,
  );
  expect(result.status).toBe("cancelled");
  expect(
    (await store.get(scope, run.id)).tasks.every(
      (task) => task.status === "cancelled",
    ),
  ).toBe(true);
});
test("public projection omits private agent transcripts and tool arguments", async () => {
  const { store, run } = await setup([task("a")]);
  const saved = await store.update(scope, run.id, (doc) => {
    doc.tasks[0].checkpoint = {
      input: [{ private: "transcript" }],
      steps: 1,
      calls: [
        { id: "c", name: "test", args: { secret: "value" }, state: "waiting" },
      ],
    };
  });
  const json = JSON.stringify(publicWorkflow(saved));
  expect(json).not.toContain("transcript");
  expect(json).not.toContain("secret");
  expect(json).toContain("pendingAction");
});
test("productivity can prepare person-requested routine changes through the granted connector", () => {
  for (const action of ["create_routine", "update_routine"]) {
    const name = `mcp__routines__${action}`;
    const ref = `routines/${action}`;
    expect(roleAllowsTool("productivity", name, false, ref, "person")).toBe(
      true,
    );
    expect(roleAllowsTool("productivity", "forged", false, ref, "person")).toBe(
      false,
    );
    expect(roleAllowsTool("productivity", name, false, ref, "routine")).toBe(
      false,
    );
    expect(
      roleAllowsTool("productivity", name, false, ref, "responsibility"),
    ).toBe(false);
    expect(roleAllowsTool("developer", name, false, ref, "person")).toBe(false);
  }
  for (const action of ["delete_routine", "create_trigger"]) {
    expect(
      roleAllowsTool(
        "productivity",
        `mcp__routines__${action}`,
        false,
        `routines/${action}`,
        "person",
      ),
    ).toBe(false);
  }
});

test("productivity can prepare a Google Meet meeting only for a person", () => {
  const name = "mcp__google-workspace__calendar_create_meet_event";
  const ref = "google-workspace/calendar_create_meet_event";
  expect(roleAllowsTool("productivity", name, false, ref, "person")).toBe(true);
  expect(roleAllowsTool("productivity", name, false, ref, "routine")).toBe(false);
  expect(roleAllowsTool("productivity", "forged", false, ref, "person")).toBe(false);
  expect(roleAllowsTool("developer", name, false, ref, "person")).toBe(false);
});

test("loading a deferred routine schema yields an approval handoff before any write", async () => {
  const name = "mcp__routines__create_routine";
  const grant = {
    name,
    ref: "routines/create_routine",
    description: "Schedule a routine",
    parameters: z.object({ cron: z.string(), instruction: z.string() }),
    execute: async () => {
      throw new Error("Unexpected routine write");
    },
  };
  const reads = Array.from({ length: 13 }, (_, i) => ({
    ...grant,
    name: `read_fixture_${i}`,
    ref: `fixture/read_${i}`,
    description: "Read an isolated fixture. ".repeat(120),
  }));
  let turn = 0;
  let saved: Checkpoint | undefined;
  const runner = createAgentRunner({
    ...scope,
    research: async () => ({ text: "unused" }),
    tools: async ({ role }) =>
      [...reads, grant]
        .filter((tool) =>
          roleAllowsTool(role, tool.name, tool !== grant, tool.ref, "person"),
        )
        .map((tool) => connectorForSpecialist(tool, true, tool !== grant)),
    call: async (_model, _effort, body) => {
      const offered = (body.tools as { name: string }[]).map(
        (tool) => tool.name,
      );
      turn++;
      if (turn === 1) {
        expect(body.instructions).toContain(name);
        expect(offered).not.toContain(name);
        expect(offered).toContain("load_tools");
        return {
          output: [
            {
              type: "function_call",
              call_id: "prepare",
              name: "load_tools",
              arguments: JSON.stringify({ names: [name] }),
            },
          ],
        };
      }
      expect(offered).toContain(name);
      return {
        output: [
          {
            type: "function_call",
            call_id: "schedule",
            name,
            arguments: JSON.stringify({
              cron: "0 9 * * *",
              instruction: "Fixture",
            }),
          },
        ],
      };
    },
  });
  await expect(
    runner({
      task: {
        ...task("schedule", "productivity"),
        status: "running",
        attempt: 1,
      },
      dependencies: [],
      signal: new AbortController().signal,
      checkpoint: async (state) => {
        saved = state;
      },
    }),
  ).rejects.toBeInstanceOf(WorkflowWaiting);
  expect(turn).toBe(2);
  expect(saved?.calls.map((call) => [call.name, call.state])).toEqual([
    ["load_tools", "completed"],
    [name, "waiting"],
  ]);
});

test("role allowlists permit reviewed office editing but exclude mail sends and specialist delegation", () => {
  expect(roleAllowsTool("productivity", "send_mail", false)).toBe(false);
  expect(roleAllowsTool("productivity", "read_mail", true)).toBe(true);
  expect(
    roleAllowsTool(
      "productivity",
      "mcp__google-drive__rename_file",
      false,
      "google-drive/rename_file",
    ),
  ).toBe(true);
  expect(
    roleAllowsTool(
      "productivity",
      "mcp__excel-live__write_range",
      false,
      "excel-live/write_range",
    ),
  ).toBe(true);
  expect(
    roleAllowsTool(
      "productivity",
      "forged_name",
      false,
      "excel-live/write_range",
    ),
  ).toBe(false);
  expect(
    roleAllowsTool(
      "productivity",
      "mcp__google-drive__delete_file",
      false,
      "google-drive/delete_file",
    ),
  ).toBe(false);
  expect(
    roleAllowsTool(
      "productivity",
      "mcp__google-workspace__gmail_send_reply",
      false,
      "google-workspace/gmail_send_reply",
    ),
  ).toBe(false);
  expect(roleAllowsTool("memory", "computer_run_command")).toBe(false);
  expect(roleAllowsTool("architect", "computer_write_file")).toBe(false);
  expect(roleAllowsTool("developer", "run_multi_agent_workflow")).toBe(false);
});
const response = (text: string) => ({
  status: "completed",
  output: [{ type: "message", content: [{ type: "output_text", text }] }],
});
test("worker model uses tools, checkpoints output and resumes without repeating a completed tool", async () => {
  let modelCalls = 0,
    toolCalls = 0;
  let saved: Checkpoint | undefined;
  const call: ModelCall = async (model) => {
    expect(model).toBe(gemini4Enabled ? "gemini-4-neon" : openDuetModels.sol);
    modelCalls++;
    return modelCalls === 1
      ? {
          status: "completed",
          output: [
            {
              type: "function_call",
              call_id: "c",
              name: "computer_read_file",
              arguments: '{"path":"a.txt"}',
            },
          ],
        }
      : response(JSON.stringify(outcome));
  };
  const runner = createAgentRunner({
    ownerId: "a",
    botId: "b",
    call,
    research: async () => ({ text: "research" }),
    tools: async () => [
      {
        definition: {
          name: "computer_read_file",
          description: "read",
          parameters: { type: "object" },
        },
        execute: async () => {
          toolCalls++;
          return "file data";
        },
      },
    ],
  });
  const result = await runner({
    task: { ...task("a", "developer"), status: "running", attempt: 1 },
    dependencies: [],
    signal: new AbortController().signal,
    checkpoint: async (state) => {
      saved = state;
    },
  });
  expect(result).toEqual(outcome);
  expect(toolCalls).toBe(1);
  await runner({
    task: {
      ...task("a", "developer"),
      status: "running",
      attempt: 1,
      checkpoint: saved,
    },
    dependencies: [],
    signal: new AbortController().signal,
    checkpoint: async () => {},
  });
  expect(toolCalls).toBe(1);
  expect(modelCalls).toBe(2);
});
test("approval refusal becomes a durable waiting action", async () => {
  let saved: Checkpoint | undefined;
  const runner = createAgentRunner({
    ownerId: "a",
    botId: "b",
    call: async () => ({
      status: "completed",
      output: [
        {
          type: "function_call",
          call_id: "c",
          name: "computer_run_command",
          arguments: '{"command":"echo x"}',
        },
      ],
    }),
    research: async () => ({ text: "r" }),
    tools: async () => [
      {
        definition: {
          name: "computer_run_command",
          description: "run",
          parameters: { type: "object" },
        },
        execute: async () => {
          throw new ApprovalRefusedError("needs approval");
        },
      },
    ],
  });
  await expect(
    runner({
      task: { ...task("a", "operator"), status: "running", attempt: 1 },
      dependencies: [],
      signal: new AbortController().signal,
      checkpoint: async (state) => {
        saved = state;
      },
    }),
  ).rejects.toBeInstanceOf(WorkflowWaiting);
  expect(saved?.calls[0].state).toBe("waiting");
});
test("evaluator receives real tool observations in a separate context", async () => {
  const evaluate = createEvaluator(
    async (model, effort, body) => {
      expect(model).toBe(gemini4Enabled ? "gemini-4-argon" : openDuetModels.sol);
      expect(effort).toBe(gemini4Enabled ? "medium" : "high");
      expect(JSON.parse(String(body.input)).observedToolResults[0].result).toBe(
        "exitCode=0",
      );
      return response('{"accepted":true,"feedback":"Verified"}');
    },
    "owner",
    "bot",
  );
  expect(
    (
      await evaluate(
        {
          ...task("a"),
          status: "reviewing",
          attempt: 1,
          checkpoint: {
            input: [],
            steps: 1,
            calls: [
              {
                id: "c",
                name: "test",
                args: {},
                state: "completed",
                result: "exitCode=0",
              },
            ],
          },
        },
        outcome,
        new AbortController().signal,
      )
    ).accepted,
  ).toBe(true);
});

for (const role of roles.filter((role) => role !== "researcher")) {
  test(`${role} receives the authoritative workflow ID and is automatically evaluated`, async () => {
    const { run, engine } = await setup([task("historical", role)]);
    let evaluations = 0;
    const runner = createAgentRunner({
      ownerId: scope.ownerId,
      botId: scope.botId,
      research: async () => ({ text: "unused" }),
      tools: async () => [],
      call: async (_model, _effort, body) => {
        const input = body.input as { content: string }[];
        const assignment = JSON.parse(input[0]!.content);
        expect(assignment.workflowContext.workflowId).toBe(run.id);
        expect(assignment.workflowContext.workflowObjective).toBe(
          run.objective,
        );
        expect(String(body.instructions)).toContain(
          JSON.stringify(run.objective),
        );
        expect(assignment.workflowContext.taskId).toBe("historical");
        expect(String(body.instructions)).toContain(
          "automatically submits your returned result",
        );
        return response(JSON.stringify(outcome));
      },
    });
    const evaluate = createEvaluator(
      async (_model, _effort, body) => {
        const input = JSON.parse(String(body.input));
        expect(input.workflowEvidence.workflowId).toBe(run.id);
        expect(input.workflowEvidence.workflowObjective).toBe(run.objective);
        expect(input.workflowEvidence.stage).toBe("evaluating");
        expect(input.outcome).toEqual(outcome);
        evaluations++;
        return response(
          '{"accepted":true,"feedback":"Synthetic lifecycle verification"}',
        );
      },
      scope.ownerId,
      scope.botId,
    );
    const result = await engine.execute(scope, run.id, runner, evaluate);
    expect(result.status).toBe("completed");
    expect(result.id).toBe(run.id);
    expect(evaluations).toBe(1);
    expect(result.tasks[0]?.attempt).toBe(1);
    expect(result.tasks[0]?.checkpoint?.calls).toEqual([]);
  });
}

test("developer retains failed test evidence and reruns the same command after a correction", async () => {
  const { run, engine } = await setup([task("code", "developer")]);
  let turns = 0;
  let executions = 0;
  let edits = 0;
  let reviews = 0;
  const runner = createAgentRunner({
    ownerId: scope.ownerId,
    botId: scope.botId,
    research: async () => ({ text: "unused" }),
    tools: async () => [
      {
        definition: {
          name: "computer_run_command",
          description: "Test",
          parameters: { type: "object" },
        },
        execute: async () =>
          JSON.stringify({
            exitCode: ++executions === 1 ? 1 : 0,
            revision: edits,
          }),
      },
      {
        definition: {
          name: "computer_write_file",
          description: "Authorized synthetic edit",
          parameters: { type: "object" },
        },
        execute: async () => {
          edits++;
          return "corrected";
        },
      },
    ],
    call: async (_model, _effort, body) => {
      turns++;
      if (turns === 3) {
        expect(JSON.stringify(body.input)).toContain(
          "Fix the failing assertion",
        );
        expect(JSON.stringify(body.input)).toContain("exitCode");
      }
      if (turns === 2 || turns === 5) return response(JSON.stringify(outcome));
      return {
        status: "completed",
        output: [
          {
            type: "function_call",
            call_id: `code-${turns}`,
            name: turns === 3 ? "computer_write_file" : "computer_run_command",
            arguments:
              turns === 3
                ? '{"path":"synthetic.py","content":"fixed"}'
                : '{"command":"python synthetic.py"}',
          },
        ],
      };
    },
  });
  const result = await engine.execute(scope, run.id, runner, async () => ({
    accepted: ++reviews === 2,
    feedback: "Fix the failing assertion",
  }));
  expect(result.status).toBe("completed");
  expect(executions).toBe(2);
  expect(edits).toBe(1);
  const calls = result.tasks[0]!.checkpoint!.calls;
  expect(calls).toHaveLength(3);
  expect(JSON.parse(calls[0]!.result!).exitCode).toBe(1);
  expect(JSON.parse(calls[2]!.result!).exitCode).toBe(0);
  expect(calls[2]!.reusedFromCallId).toBeUndefined();
});

test("a rejected research verdict with pending claim IDs does not repeat broad research or unlock dependents", async () => {
  const next = task("report", "architect");
  next.dependsOn = ["research"];
  const { run, engine } = await setup([task("research", "researcher"), next]);
  const calls: string[] = [];
  const result = await engine.execute(
    scope,
    run.id,
    async ({ task, checkpoint }) => {
      calls.push(task.id);
      await checkpoint({
        steps: 1,
        input: [],
        final: "saved",
        calls: [
          {
            id: "first",
            name: "vertex_grounded_research",
            state: "completed",
            args: {},
            result: "saved evidence",
          },
        ],
      });
      return outcome;
    },
    async () => ({
      accepted: false,
      feedback: "Falta acreditar el precio.",
      pendingClaims: [{ id: "price", statement: "El plan cuesta diez." }],
    }),
  );
  expect(calls).toEqual(["research"]);
  expect(result.status).toBe("failed");
  expect(result.tasks[0]?.attempt).toBe(1);
  expect(result.tasks[0]?.checkpoint?.calls).toHaveLength(1);
  expect(result.tasks[0]?.outcome).toEqual(outcome);
  expect(result.tasks[0]?.verdict?.pendingClaims?.[0]?.id).toBe("price");
  expect(result.tasks[1]?.status).toBe("pending");
});

test("research correction receives acceptance and feedback, preserves grounding, and resumes without repeating it", async () => {
  const { run, engine } = await setup([task("research", "researcher")]);
  const source = { title: "Python", url: "https://docs.python.org/3/" };
  let requests = 0;
  let reviews = 0;
  const runner = createAgentRunner({
    ownerId: scope.ownerId,
    botId: scope.botId,
    tools: async () => [],
    call: async () => {
      throw new Error("Research must use its dedicated provider");
    },
    research: async (_task, _signal, context) => {
      requests++;
      expect(context?.workflowId).toBe(run.id);
      expect(context?.acceptance).toEqual(["Return an accurate result"]);
      if (requests === 2) {
        expect(context?.revision).toEqual({
          previous: { text: "Original", sources: [source] },
          feedback: "Clarify decimal rounding",
        });
      }
      return {
        text: requests === 1 ? "Original" : "Corrected",
        sources: [source],
      };
    },
  });
  const result = await engine.execute(
    scope,
    run.id,
    runner,
    async (current) => {
      reviews++;
      expect(current.checkpoint?.calls).toHaveLength(reviews);
      expect(JSON.parse(current.checkpoint!.calls[0]!.result!).text).toBe(
        "Original",
      );
      return { accepted: reviews === 2, feedback: "Clarify decimal rounding" };
    },
  );
  expect(result.status).toBe("completed");
  expect(result.tasks[0]?.outcome?.sources).toEqual([source]);
  const current = result.tasks[0]!;
  expect(current.checkpoint?.calls.map((call) => call.name)).toEqual([
    "vertex_grounded_research",
    "vertex_research_revision",
  ]);
  // A crash between saving the provider response and evaluation must not search again.
  expect(
    await runner({
      task: current,
      dependencies: [],
      signal: new AbortController().signal,
      checkpoint: async () => {},
    }),
  ).toEqual(current.outcome!);
  expect(requests).toBe(2);
});

test("searches actually reported on an incomplete provider generation are kept without a successful research result", async () => {
  const { engine, run } = await setup([task("research", "researcher")]);
  let evaluations = 0;
  const receipt: ResearchEvidence = {
    version: 1,
    queries: ["example query"],
    grounding: [],
    supports: [],
    pages: [],
  };
  const runner = createAgentRunner({
    ownerId: scope.ownerId,
    botId: scope.botId,
    call: async () => {
      throw Error("Unexpected model call");
    },
    tools: async () => [],
    research: async () => {
      const error = new SpecialistFailure("incomplete");
      error.researchEvidence = receipt;
      throw error;
    },
  });
  const evaluate = async () => {
    evaluations++;
    return { accepted: false, feedback: "Unexpected review" };
  };
  const result = await engine.execute(scope, run.id, runner, evaluate);
  const saved = result.tasks[0]!;
  expect(result.status).toBe("failed");
  expect(saved.outcome).toBeUndefined();
  expect(saved.checkpoint?.final).toBeUndefined();
  const first = saved.checkpoint!.calls[0]!;
  expect(first.name).toBe("vertex_incomplete_research");
  expect(JSON.parse(first.result!)).toEqual({
    model: "gemini-4-argon",
    failure: "incomplete",
    researchEvidence: receipt,
  });
  const retry = await engine.execute(
    scope,
    run.id,
    runner,
    evaluate,
    undefined,
    ["research"],
  );
  const calls = retry.tasks[0]!.checkpoint!.calls;
  expect(calls[0]).toEqual(first);
  expect(calls[1]!.id).not.toBe(first.id);
  expect(evaluations).toBe(0);
});

test("research provider evidence reaches evaluation only after a successful grounded call", async () => {
  const officialUrl = "https://openai.com/research/example";
  const { run, engine } = await setup([{
    ...task("research", "researcher"),
    objective: `Validate the stated date using (${officialUrl}) or https://openai.com/rss.xml and https://untrusted.test/example.`,
  }]);
  const source = {
    title: "Official documentation",
    url: "https://docs.python.org/3/library/json.html",
  };
  let observed = 0;
  const evaluate = createEvaluator(
    async (_model, _effort, body) => {
      const input = JSON.parse(String(body.input));
      const observation = input.observedToolResults[0];
      expect(observation.tool).toBe("vertex_grounded_research");
      expect(observation.state).toBe("completed");
      expect(JSON.parse(observation.result).groundingSources).toEqual([source]);
      expect(JSON.parse(observation.result).researchEvidence).toEqual(
        recordedPages,
      );
      observed++;
      return response(
        '{"accepted":true,"feedback":"Provider evidence received","pendingStatements":[]}',
      );
    },
    "alice",
    "bot",
  );
  const runner = createAgentRunner({
    ownerId: "alice",
    botId: "bot",
    call: async () => {
      throw new Error("Research must use its dedicated provider");
    },
    research: async (_objective, _signal, context) => {
      expect(context?.officialSourceUrls).toEqual([officialUrl]);
      return {
        text: "json.load reads JSON from a file.",
        sources: [source],
        researchEvidence: recordedPages,
      };
    },
    tools: async () => [],
  });
  const result = await engine.execute(scope, run.id, runner, evaluate);
  expect(result.status).toBe("completed");
  expect(observed).toBe(1);

  let checkpoints = 0;
  const failed = createAgentRunner({
    ownerId: "alice",
    botId: "bot",
    call: async () => response(""),
    research: async () => {
      throw new Error("Provider failed");
    },
    tools: async () => [],
  });
  await expect(
    failed({
      task: { ...task("failed", "researcher"), status: "running", attempt: 1 },
      dependencies: [],
      signal: new AbortController().signal,
      checkpoint: async () => {
        checkpoints++;
      },
    }),
  ).rejects.toThrow("Provider failed");
  expect(checkpoints).toBe(0);
});

test("large project guides retain complete rules and review revision through the worker tool loop", async () => {
  const instructions = {
    ok: true,
    paths: ["project/input.json"],
    files: [{ path: "AGENTS.md", text: "Read-only task. ".repeat(2100) }],
    revision: "a".repeat(64),
    guidance: "Pass revision as instructionsRevision to the command.",
  };
  let calls = 0;
  let executions = 0;
  let saved: Checkpoint | undefined;
  const runner = createAgentRunner({
    ownerId: "alice",
    botId: "bot",
    research: async () => ({ text: "unused" }),
    call: async (_model, _effort, body) => {
      calls++;
      if (calls === 2) {
        const input = body.input as Record<string, unknown>[];
        const returned = input.find(
          (item) => item.type === "function_call_output",
        );
        expect(JSON.parse(String(returned?.output))).toEqual(instructions);
      }
      if (calls === 3) return response(JSON.stringify(outcome));
      return {
        status: "completed",
        output: [
          {
            type: "function_call",
            call_id: `call-${calls}`,
            name:
              calls === 1
                ? "computer_project_instructions"
                : "computer_run_command",
            arguments: JSON.stringify(
              calls === 1
                ? { paths: ["project/input.json"], shell: true }
                : {
                    command: "read-only test",
                    instructionsRevision: instructions.revision,
                  },
            ),
          },
        ],
      };
    },
    tools: async () => [
      {
        definition: {
          name: "computer_project_instructions",
          description: "rules",
          parameters: {},
        },
        execute: async () => instructions,
      },
      {
        definition: {
          name: "computer_run_command",
          description: "command",
          parameters: {},
        },
        execute: async (args) => {
          expect(args.instructionsRevision).toBe(instructions.revision);
          executions++;
          return "exitCode=0";
        },
      },
    ],
  });
  const result = await runner({
    task: { ...task("developer", "developer"), status: "running", attempt: 1 },
    dependencies: [],
    signal: new AbortController().signal,
    checkpoint: async (state) => {
      saved = state;
    },
  });
  expect(executions).toBe(1);
  let guide = "";
  const evaluate = createEvaluator(
    async (_model, _effort, body) => {
      if (typeof body.input === "string") {
        const observed = JSON.parse(body.input).observedToolResults;
        expect(observed[0].args.shell).toBe(true);
        expect(observed[1].args.instructionsRevision).toBe(instructions.revision);
        const partial = observed[0].partial?.result;
        guide = partial ? observed[0].result.slice(0, partial.nextOffset) : observed[0].result;
        if (partial?.remainingText) guide += partial.remainingText;
        else if (partial) {
          const output = [];
          for (let offset = partial.nextOffset; offset < partial.totalCharacters; offset += 2000)
            output.push({ type: "function_call" as const, name: "read_observation", call_id: "guide-" + offset,
              arguments: JSON.stringify({ callId: observed[0].callId, field: "result", offset, limit: 2000 }) });
          return { output };
        }
      } else {
        const reads = (body.input as { type: string; output?: string }[])
          .filter(entry => entry.type === "function_call_output");
        guide += reads.map(entry => JSON.parse(entry.output!).text).join("");
      }
      expect(JSON.parse(guide)).toEqual(instructions);
      return response(
        '{"accepted":true,"feedback":"Complete observed evidence"}',
      );
    },
    "alice",
    "bot",
  );
  expect(
    (
      await evaluate(
        {
          ...task("developer", "developer"),
          status: "reviewing",
          attempt: 1,
          checkpoint: saved,
        },
        result,
        new AbortController().signal,
      )
    ).accepted,
  ).toBe(true);
  const refusal = {
    ok: false,
    refused: true,
    projectInstructions: instructions,
  };
  expect(
    JSON.parse(
      workflowToolOutput("computer_run_command", JSON.stringify(refusal)),
    ),
  ).toEqual(refusal);
  expect(workflowToolOutput("computer_read_file", "x".repeat(30000))).toContain(
    "Output truncated",
  );
});

test("an interrupted review with a final specialist receipt can issue just one saved verdict", async () => {
  const { engine, run, store } = await savedReviewFixture("operator");
  const before = await store.update(scope, run.id, doc => {
    const task = doc.tasks[0]!;
    task.role = "guionista";
    delete task.verdict;
    task.checkpoint!.final = JSON.stringify(task.outcome);
  });
  const reason = "Vertex model response was incomplete (MAX_TOKENS).";
  await expect(engine.reevaluateSavedEvidence(scope, run.id, "source", async () => {
    throw new Error(reason);
  }, savedReviewReason)).rejects.toThrow(reason);
  const interrupted = await store.get(scope, run.id);
  expect(interrupted.events.findLast(event => event.type === "evaluation.interrupted")?.detail).toBe(reason);
  expect(interrupted.tasks[0]!.verdict).toBeUndefined();
  expect(interrupted.tasks[0]!.checkpoint).toEqual(before.tasks[0]!.checkpoint);
  let evaluations = 0;
  const review = () => engine.reevaluateSavedEvidence(scope, run.id, "source", async () => {
    evaluations++;
    return { accepted: true, feedback: "Se comprobó el resultado guardado." };
  }, savedReviewReason);
  const result = await review();
  await review();
  expect(evaluations).toBe(1);
  expect(result.tasks[0]!.checkpoint).toEqual(before.tasks[0]!.checkpoint);
  expect(result.tasks[0]!.attempt).toBe(before.tasks[0]!.attempt);
});

test("a saved research evaluation stopped by the input budget resumes the verdict without a second search", async () => {
  const { engine, run, store } = await setup([task("research", "researcher")]);
  let searches = 0;
  const runResearch: Runner = async ({ checkpoint }) => {
    searches++;
    await checkpoint({ steps: 1, input: [], final: JSON.stringify(outcome), calls: [{
      id: "observed", name: "vertex_grounded_research", state: "completed", args: {}, result: "{\"confirmed\":true}",
    }] });
    return outcome;
  };
  const failed = await engine.execute(scope, run.id, runResearch, async () => {
    throw new ModelInputBudgetError(28333, 27808);
  });
  expect(failed.tasks[0]!.reason).toStartWith("Evaluación: La petición");
  const oldRow = await store.update(scope, run.id, doc => {
    doc.tasks[0]!.reason = doc.tasks[0]!.reason!.replace(/^Evaluación: /, "");
  });
  expect(() => validateFailedTaskRetry(oldRow, ["research"])).not.toThrow();
  const resumed = await engine.execute(scope, run.id, runResearch, accepted, undefined, ["research"]);
  expect(resumed.status).toBe("completed");
  expect(searches).toBe(1);
  expect(resumed.tasks[0]!.checkpoint).toEqual(failed.tasks[0]!.checkpoint);
});
