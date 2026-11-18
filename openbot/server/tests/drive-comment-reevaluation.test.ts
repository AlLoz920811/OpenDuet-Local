import { expect, test } from "bun:test";
import type {
  Task,
  TaskState,
  ToolCall,
  Workflow,
} from "../src/openduet/multiagent/contracts";
import {
  createWorkflowEngine,
  type Evaluator,
} from "../src/openduet/multiagent/engine";
import {
  newWorkflow,
  type Scope,
  type WorkflowStore,
} from "../src/openduet/multiagent/store";

const scope: Scope = {
  ownerId: "synthetic-owner",
  botId: "synthetic-bot",
  threadId: "synthetic-drive-thread",
};
const reason =
  "The person explicitly authorized recognizing the location and quote format without replay.";
const targetId = "comments";
const fileId = "synthetic-file";
const commentId = "doco.synthetic-comment";
const location = "Final paragraph";
const quote = "Verified document marker";
const message = "Verified comment marker";
const expectedContent = `${location}\nCita: «${quote}»\n\n${message}`;
const priorVerdict = {
  accepted: false,
  feedback: "The content has a location and quote prefix.",
};
const accepted: Evaluator = async () => ({
  accepted: true,
  feedback: "All saved evidence satisfies the clarified format.",
});

function memoryStore() {
  const rows = new Map<string, Workflow>();
  const leases = new Map<string, string>();
  const check = (s: Scope, id: string) => {
    const row = rows.get(id);
    if (
      !row ||
      row.ownerId !== s.ownerId ||
      row.botId !== s.botId ||
      row.threadId !== s.threadId
    ) {
      throw new Error("Workflow not found in this scope.");
    }
    return row;
  };
  const store: WorkflowStore = {
    async create(s, _key, sourceRunId, plan) {
      const row = newWorkflow(s, sourceRunId, plan);
      rows.set(row.id, row);
      return structuredClone(row);
    },
    async get(s, id) {
      return structuredClone(check(s, id));
    },
    async update(s, id, change, lease) {
      const row = check(s, id);
      if (lease && leases.get(id) !== lease) throw new Error("Lease lost.");
      const next = structuredClone(row);
      if (next.status !== "cancelled") change(next);
      rows.set(id, next);
      return structuredClone(next);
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
    async renew(s, id, lease) {
      check(s, id);
      return leases.get(id) === lease;
    },
    async acquireComputer() {
      throw new Error("Evaluation must not acquire a computer.");
    },
    async releaseComputer() {},
  };
  return store;
}
const savedEvidence = (task: TaskState) =>
  structuredClone({
    objective: task.objective,
    acceptance: task.acceptance,
    outcome: task.outcome,
    checkpoint: task.checkpoint,
    attempt: task.attempt,
  });
const target = (run: Workflow) =>
  run.tasks.find((task) => task.id === targetId)!;
const task = (id: string, dependsOn: string[] = []): Task => ({
  id,
  role: "productivity",
  objective:
    id === targetId
      ? "Create one comment with an exact message, location and quote."
      : "Previously verified office task.",
  acceptance: ["One exact marker; preserve previous content and comments."],
  dependsOn,
});
async function setup(extraTasks: Task[] = []) {
  const store = memoryStore();
  const run = await store.create(scope, "synthetic-request", "original-run", {
    objective: "Verify existing office changes without repeating effects.",
    tasks: [
      task("docs"),
      task("sheets", ["docs"]),
      task("slides", ["sheets"]),
      task(targetId, ["slides"]),
      ...extraTasks,
    ],
  });
  const oldComment = {
    id: "doco.old",
    content: "Existing comment",
    resolved: true,
    replies: [{ id: "doco.old-reply", content: "Resolved", action: "resolve" }],
  };
  const newComment = {
    id: commentId,
    content: expectedContent,
    quotedFileContent: { mimeType: "text/html", value: quote },
    replies: [],
  };
  const document = {
    documentId: fileId,
    body: {
      content: [
        { paragraph: { elements: [{ textRun: { content: `${quote}\n` } }] } },
      ],
    },
  };
  const call = (
    id: string,
    name: string,
    args: Record<string, unknown>,
    result: unknown,
  ): ToolCall => ({
    id,
    name: `mcp__google-drive__${name}`,
    args,
    state: "completed",
    result: JSON.stringify(result),
  });
  const calls: ToolCall[] = [
    call(
      "doc-before",
      "get_document",
      { fileId },
      { ...document, revisionId: "before" },
    ),
    call(
      "comments-before",
      "list_comments",
      { fileId },
      { comments: [oldComment] },
    ),
    {
      ...call(
        "create",
        "create_comment",
        { fileId, location, quote, content: message },
        newComment,
      ),
      resumedFromApprovalWait: true,
    },
    call(
      "doc-after",
      "get_document",
      { fileId },
      { ...document, revisionId: "after" },
    ),
    call(
      "comments-after",
      "list_comments",
      { fileId },
      { comments: [oldComment, newComment] },
    ),
  ];
  await store.update(scope, run.id, (doc) => {
    doc.status = "failed";
    for (const prior of doc.tasks.slice(0, 3)) {
      prior.status = "completed";
      prior.attempt = 1;
      prior.outcome = {
        text: "Verified",
        evidence: ["Saved observations"],
        artifacts: [],
      };
      prior.verdict = { accepted: true, feedback: "Verified" };
    }
    const current = target(doc);
    current.status = "failed";
    current.attempt = 2;
    current.verdict = structuredClone(priorVerdict);
    current.reason = "Evaluation rejected the result after two attempts.";
    current.outcome = {
      text: "One comment exists but contains location and quote before the message.",
      evidence: [expectedContent],
      artifacts: [
        `https://docs.google.com/document/d/${fileId}/edit?disco=${commentId}`,
      ],
    };
    current.checkpoint = {
      steps: 4,
      final: JSON.stringify(current.outcome),
      calls,
      input: calls.flatMap((c) => [
        {
          type: "function_call",
          call_id: c.id,
          name: c.name,
          arguments: JSON.stringify(c.args),
        },
        { type: "function_call_output", call_id: c.id, output: c.result },
      ]),
    };
    doc.events.push({
      at: "2026-11-17T18:00:00.000Z",
      type: "evaluation.rejected",
      taskId: targetId,
      detail: priorVerdict.feedback,
    });
  });
  return {
    store,
    run: await store.get(scope, run.id),
    engine: createWorkflowEngine(store),
  };
}

test("Drive reevaluation uses saved exact-format observations and preserves all performed work", async () => {
  const { store, run, engine } = await setup();
  const before = savedEvidence(target(run));
  let evaluations = 0;
  const result = await engine.reevaluateDriveComment(
    scope,
    run.id,
    targetId,
    async (current, outcome, _signal, context) => {
      evaluations++;
      expect(savedEvidence(current)).toEqual(before);
      expect(outcome).toEqual(before.outcome);
      expect(context?.preparationAllowance).toBeUndefined();
      expect(context?.driveCommentFormatAllowance).toEqual({
        kind: "google-drive-comment-v1",
        reason,
        fileId,
        commentId,
        location,
        quote,
        message,
        expectedContent,
      });
      expect(context?.completedDependencies[0].id).toBe("slides");
      // The evaluator receives detached copies, never writable store objects.
      current.checkpoint!.calls.length = 0;
      outcome.evidence.length = 0;
      return {
        accepted: true,
        feedback: "Saved format and all other criteria verified.",
      };
    },
    reason,
  );
  expect(evaluations).toBe(1);
  expect(result.status).toBe("completed");
  expect(target(result).status).toBe("completed");
  expect(target(result).reason).toBeUndefined();
  expect(savedEvidence(target(result))).toEqual(before);
  expect(result.tasks.slice(0, 3)).toEqual(run.tasks.slice(0, 3));
  expect(result.events[0]).toEqual(run.events[0]);
  const reopened = result.events.filter(
    (event) => event.type === "evaluation.reopened",
  );
  expect(reopened).toHaveLength(1);
  expect(JSON.parse(reopened[0].detail!)).toMatchObject({
    reason,
    reevaluationKind: "google-drive-comment-v1",
    previousVerdict: priorVerdict,
    driveCommentFormatAllowance: { expectedContent, commentId },
  });
  expect(result.events.some((event) => event.type === "agent.started")).toBe(
    false,
  );
  expect(await store.get(scope, run.id)).toEqual(result);
});

test("an accepted Drive reevaluation is idempotent only for its own reevaluation kind", async () => {
  const { run, engine } = await setup();
  const first = await engine.reevaluateDriveComment(
    scope,
    run.id,
    targetId,
    accepted,
    reason,
  );
  const second = await engine.reevaluateDriveComment(
    scope,
    run.id,
    targetId,
    async () => {
      throw new Error("Must not evaluate twice.");
    },
    reason,
  );
  expect(second).toEqual(first);
  await expect(
    engine.reevaluateExcel(scope, run.id, targetId, accepted, reason),
  ).rejects.toThrow();
});

test("a rejected Drive reevaluation retains failure without scheduling or editing", async () => {
  const { run, engine } = await setup();
  const result = await engine.reevaluateDriveComment(
    scope,
    run.id,
    targetId,
    async () => ({
      accepted: false,
      feedback: "Other evidence is insufficient.",
    }),
    reason,
  );
  expect(result.status).toBe("failed");
  expect(target(result).verdict?.accepted).toBe(false);
  expect(savedEvidence(target(result))).toEqual(savedEvidence(target(run)));
  expect(result.tasks.slice(0, 3)).toEqual(run.tasks.slice(0, 3));
});

test("Drive reevaluation never schedules a pending dependent", async () => {
  const { run, engine } = await setup([task("dependent", [targetId])]);
  const result = await engine.reevaluateDriveComment(
    scope,
    run.id,
    targetId,
    accepted,
    reason,
  );
  expect(result.status).toBe("waiting");
  expect(result.tasks[4]).toEqual(run.tasks[4]);
});

for (const key of ["ownerId", "botId", "threadId"] as const) {
  test(`Drive reevaluation rejects another ${key}`, async () => {
    const { store, run, engine } = await setup();
    await expect(
      engine.reevaluateDriveComment(
        { ...scope, [key]: "foreign" },
        run.id,
        targetId,
        accepted,
        reason,
      ),
    ).rejects.toThrow();
    expect(await store.get(scope, run.id)).toEqual(run);
  });
}
for (const state of [
  "pending",
  "waiting",
  "executing",
  "uncertain",
] satisfies ToolCall["state"][]) {
  test(`Drive reevaluation refuses a ${state} observation`, async () => {
    const { store, run, engine } = await setup();
    await store.update(scope, run.id, (doc) => {
      target(doc).checkpoint!.calls[2].state = state;
    });
    const before = await store.get(scope, run.id);
    await expect(
      engine.reevaluateDriveComment(scope, run.id, targetId, accepted, reason),
    ).rejects.toThrow();
    expect(await store.get(scope, run.id)).toEqual(before);
  });
}
for (const { name, alter } of [
  {
    name: "missing outcome",
    alter: (t: TaskState) => {
      delete t.outcome;
    },
  },
  {
    name: "missing verdict",
    alter: (t: TaskState) => {
      delete t.verdict;
    },
  },
  {
    name: "accepted verdict",
    alter: (t: TaskState) => {
      t.verdict = { accepted: true, feedback: "Old verdict" };
    },
  },
  {
    name: "another specialist",
    alter: (t: TaskState) => {
      t.role = "developer";
    },
  },
  {
    name: "missing result",
    alter: (t: TaskState) => {
      delete t.checkpoint!.calls[2].result;
    },
  },
  {
    name: "unapproved creation",
    alter: (t: TaskState) => {
      delete t.checkpoint!.calls[2].resumedFromApprovalWait;
    },
  },
  {
    name: "different saved content",
    alter: (t: TaskState) => {
      const c = t.checkpoint!.calls[2];
      c.result = JSON.stringify({
        ...JSON.parse(c.result!),
        content: "Different",
      });
    },
  },
  {
    name: "completed task without own reevaluation",
    alter: (t: TaskState) => {
      t.status = "completed";
    },
  },
]) {
  test(`Drive reevaluation rejects ${name}`, async () => {
    const { store, run, engine } = await setup();
    await store.update(scope, run.id, (doc) => alter(target(doc)));
    const before = await store.get(scope, run.id);
    await expect(
      engine.reevaluateDriveComment(scope, run.id, targetId, accepted, reason),
    ).rejects.toThrow();
    expect(await store.get(scope, run.id)).toEqual(before);
  });
}
for (const status of ["running", "reviewing"] as const) {
  test(`Drive reevaluation refuses another ${status} task`, async () => {
    const { store, run, engine } = await setup([task("other")]);
    await store.update(scope, run.id, (doc) => {
      doc.tasks[4].status = status;
    });
    const before = await store.get(scope, run.id);
    await expect(
      engine.reevaluateDriveComment(scope, run.id, targetId, accepted, reason),
    ).rejects.toThrow();
    expect(await store.get(scope, run.id)).toEqual(before);
  });
}
test("Drive reevaluation requires completed dependencies", async () => {
  const { store, run, engine } = await setup();
  await store.update(scope, run.id, (doc) => {
    doc.tasks[2].status = "failed";
  });
  const before = await store.get(scope, run.id);
  await expect(
    engine.reevaluateDriveComment(scope, run.id, targetId, accepted, reason),
  ).rejects.toThrow();
  expect(await store.get(scope, run.id)).toEqual(before);
});
test("Drive reevaluation refuses a concurrent lease without changing evidence", async () => {
  const { store, run, engine } = await setup();
  expect(await store.acquire(scope, run.id, "other-operation")).toBe(true);
  await expect(
    engine.reevaluateDriveComment(scope, run.id, targetId, accepted, reason),
  ).rejects.toThrow();
  expect(await store.get(scope, run.id)).toEqual(run);
  expect(await store.renew(scope, run.id, "other-operation")).toBe(true);
  await store.release(scope, run.id, "other-operation");
  expect(
    (
      await engine.reevaluateDriveComment(
        scope,
        run.id,
        targetId,
        accepted,
        reason,
      )
    ).status,
  ).toBe("completed");
});
test("an evaluator error preserves the verdict and evidence and releases the lease", async () => {
  const { store, run, engine } = await setup();
  await expect(
    engine.reevaluateDriveComment(
      scope,
      run.id,
      targetId,
      async () => {
        throw new Error("Evaluator unavailable");
      },
      reason,
    ),
  ).rejects.toThrow();
  const after = await store.get(scope, run.id);
  expect(after.status).toBe("failed");
  expect(target(after).verdict).toEqual(priorVerdict);
  expect(savedEvidence(target(after))).toEqual(savedEvidence(target(run)));
  expect(after.tasks.slice(0, 3)).toEqual(run.tasks.slice(0, 3));
  expect(await store.acquire(scope, run.id, "after-error")).toBe(true);
  await store.release(scope, run.id, "after-error");
});
test("cancelled workflows refuse Drive reevaluation", async () => {
  const { store, run, engine } = await setup();
  await engine.cancel(scope, run.id);
  const before = await store.get(scope, run.id);
  await expect(
    engine.reevaluateDriveComment(scope, run.id, targetId, accepted, reason),
  ).rejects.toThrow();
  expect(await store.get(scope, run.id)).toEqual(before);
});
test("cancelling a Drive evaluation cannot resurrect its workflow", async () => {
  const { store, run, engine } = await setup();
  let entered!: () => void;
  let finish!: () => void;
  const evaluating = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const blocked = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const pending = engine.reevaluateDriveComment(
    scope,
    run.id,
    targetId,
    async () => {
      entered();
      await blocked;
      return { accepted: true, feedback: "Late evaluation" };
    },
    reason,
  );
  await evaluating;
  await engine.cancel(scope, run.id);
  const cancelled = await store.get(scope, run.id);
  finish();
  await pending.catch(() => undefined);
  expect(await store.get(scope, run.id)).toEqual(cancelled);
  expect(savedEvidence(target(cancelled))).toEqual(savedEvidence(target(run)));
  expect(await store.acquire(scope, run.id, "after-cancel")).toBe(true);
  await store.release(scope, run.id, "after-cancel");
});
for (const invalidReason of ["", " ", "x".repeat(1001)]) {
  test(`Drive reevaluation requires bounded authorization (${invalidReason.length})`, async () => {
    const { store, run, engine } = await setup();
    await expect(
      engine.reevaluateDriveComment(
        scope,
        run.id,
        targetId,
        accepted,
        invalidReason,
      ),
    ).rejects.toThrow();
    expect(await store.get(scope, run.id)).toEqual(run);
  });
}
