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
import { createEvaluator } from "../src/openduet/multiagent/runners";
import {
  newWorkflow,
  type Scope,
  type WorkflowStore,
} from "../src/openduet/multiagent/store";

const scope: Scope = {
  ownerId: "synthetic-owner",
  botId: "synthetic-bot",
  threadId: "synthetic-excel-thread",
};
const reason = "The person explicitly permits load_tools as Excel preparation.";
const taskId = "verify-excel";
const originalVerdict = {
  accepted: false,
  feedback:
    "The file changes passed, but load_tools violated the test contract.",
};
const accepted: Evaluator = async () => ({
  accepted: true,
  feedback: "Saved observations satisfy the clarified contract.",
});
const task = (id: string, dependsOn: string[] = []): Task => ({
  id,
  role: "productivity",
  objective: "Use only Excel to edit C1 and save the synthetic workbook.",
  acceptance: ["C1 contains Verified", "The same workbook was saved"],
  dependsOn,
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
    )
      throw new Error("Workflow not found in this scope.");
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
      throw new Error("Evaluation must never acquire the shared computer.");
    },
    async releaseComputer() {},
  };
  return store;
}

function evidence(t: TaskState) {
  return structuredClone({
    objective: t.objective,
    acceptance: t.acceptance,
    outcome: t.outcome,
    checkpoint: t.checkpoint,
    attempt: t.attempt,
  });
}

async function setup(extraTasks: Task[] = []) {
  const store = memoryStore();
  const run = await store.create(scope, "synthetic-request", "original-run", {
    objective: "Synthetic Excel verification",
    tasks: [task(taskId), ...extraTasks],
  });
  await store.update(scope, run.id, (doc) => {
    doc.status = "failed";
    const target = doc.tasks[0];
    target.status = "failed";
    target.attempt = 2;
    target.reason = "Evaluation rejected the result after two attempts.";
    target.verdict = structuredClone(originalVerdict);
    target.outcome = {
      text: "C1 was verified and the same workbook saved.",
      evidence: ["C1=Verified", "saved=true"],
      artifacts: ["synthetic.xlsx"],
    };
    target.checkpoint = {
      steps: 5,
      final: JSON.stringify(target.outcome),
      input: [{ role: "assistant", content: "Original signed observations" }],
      calls: [
        {
          id: "load-call",
          name: "load_tools",
          args: { names: ["mcp__excel-live__write_range"] },
          state: "completed",
          result: '{"loaded":["mcp__excel-live__write_range"]}',
        },
        {
          id: "write-call",
          name: "mcp__excel-live__write_range",
          args: {
            workbook: "synthetic.xlsx",
            sheet: "Prueba",
            range: "C1",
            values: [["Verified"]],
            expectedHash: "synthetic-range-hash",
          },
          state: "completed",
          result: '{"values":[["Verified"]]}',
          resumedFromApprovalWait: true,
        },
        {
          id: "save-call",
          name: "mcp__excel-live__save_workbook",
          args: { workbook: "synthetic.xlsx" },
          state: "completed",
          result: '{"saved":true}',
          resumedFromApprovalWait: true,
        },
      ],
    };
    doc.events.push({
      at: "2026-11-11T12:00:00.000Z",
      taskId,
      type: "evaluation.rejected",
      detail: originalVerdict.feedback,
    });
  });
  return {
    store,
    run: await store.get(scope, run.id),
    engine: createWorkflowEngine(store),
  };
}

test("Excel reevaluation permits only preparation and preserves all performed work", async () => {
  const { store, run, engine } = await setup();
  const before = evidence(run.tasks[0]);
  let evaluations = 0;
  const result = await engine.reevaluateExcel(
    scope,
    run.id,
    taskId,
    async (current, outcome, _signal, context) => {
      evaluations++;
      expect(evidence(current)).toEqual(before);
      expect(outcome).toEqual(before.outcome);
      expect(context?.workflowId).toBe(run.id);
      expect(context?.stage).toBe("evaluating");
      expect(context?.preparationAllowance).toEqual({
        tools: ["load_tools"],
        reason,
      });
      expect(current.checkpoint?.calls.map((c) => c.id)).toEqual([
        "load-call",
        "write-call",
        "save-call",
      ]);
      return accepted(current, outcome, _signal, context);
    },
    reason,
  );
  expect(evaluations).toBe(1);
  expect(result.id).toBe(run.id);
  expect(result.sourceRunId).toBe("original-run");
  expect(result.status).toBe("completed");
  expect(result.tasks[0].status).toBe("completed");
  expect(result.tasks[0].reason).toBeUndefined();
  expect(evidence(result.tasks[0])).toEqual(before);
  expect(result.events[0]).toEqual(run.events[0]);
  const opened = result.events.filter((e) => e.type === "evaluation.reopened");
  expect(opened).toHaveLength(1);
  expect(opened[0].taskId).toBe(taskId);
  expect(JSON.parse(opened[0].detail!)).toMatchObject({
    reason,
    previousVerdict: originalVerdict,
  });
  expect(
    result.events.some(
      (e) => e.type === "evaluation.accepted" && e.taskId === taskId,
    ),
  ).toBe(true);
  expect(await store.get(scope, run.id)).toEqual(result);
});

test("rejected Excel reevaluation does not start a correction or alter tool evidence", async () => {
  const { run, engine } = await setup();
  let evaluations = 0;
  const result = await engine.reevaluateExcel(
    scope,
    run.id,
    taskId,
    async () => {
      evaluations++;
      return {
        accepted: false,
        feedback: "The save evidence is insufficient.",
      };
    },
    reason,
  );
  expect(evaluations).toBe(1);
  expect(result.status).toBe("failed");
  expect(result.tasks[0].status).toBe("failed");
  expect(result.tasks[0].verdict?.accepted).toBe(false);
  expect(evidence(result.tasks[0])).toEqual(evidence(run.tasks[0]));
  expect(
    result.events.filter((e) => e.type === "evaluation.rejected"),
  ).toHaveLength(2);
  expect(result.events.some((e) => e.type === "agent.started")).toBe(false);
});

test("successful Excel reevaluation never schedules a pending dependent", async () => {
  const { store, run, engine } = await setup([task("dependent", [taskId])]);
  const beforeDependent = run.tasks[1];
  let evaluations = 0;
  const result = await engine.reevaluateExcel(
    scope,
    run.id,
    taskId,
    async () => {
      evaluations++;
      return { accepted: true, feedback: "Verified" };
    },
    reason,
  );
  expect(evaluations).toBe(1);
  expect(result.status).toBe("waiting");
  expect(result.tasks[1]).toEqual(beforeDependent);
  expect((await store.get(scope, run.id)).tasks[1].status).toBe("pending");
});

test("successful Excel reevaluation preserves another failed task and workflow failure", async () => {
  const { store, run, engine } = await setup([task("other")]);
  await store.update(scope, run.id, (doc) => {
    doc.tasks[1].status = "failed";
  });
  const other = (await store.get(scope, run.id)).tasks[1];
  const result = await engine.reevaluateExcel(
    scope,
    run.id,
    taskId,
    accepted,
    reason,
  );
  expect(result.status).toBe("failed");
  expect(result.tasks[0].status).toBe("completed");
  expect(result.tasks[1]).toEqual(other);
});

test("repeating an accepted reevaluation is a no-op, with no additional model call", async () => {
  const { run, engine } = await setup();
  const first = await engine.reevaluateExcel(
    scope,
    run.id,
    taskId,
    accepted,
    reason,
  );
  const second = await engine.reevaluateExcel(
    scope,
    run.id,
    taskId,
    async () => {
      throw new Error("The evaluator must not run twice.");
    },
    reason,
  );
  expect(second).toEqual(first);
});

for (const key of ["ownerId", "botId", "threadId"] as const) {
  test(`Excel reevaluation rejects another ${key}`, async () => {
    const { store, run, engine } = await setup();
    await expect(
      engine.reevaluateExcel(
        { ...scope, [key]: "foreign" },
        run.id,
        taskId,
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
  test(`Excel reevaluation refuses a ${state} tool call`, async () => {
    const { store, run, engine } = await setup();
    await store.update(scope, run.id, (doc) => {
      doc.tasks[0].checkpoint!.calls[1].state = state;
    });
    const before = await store.get(scope, run.id);
    await expect(
      engine.reevaluateExcel(scope, run.id, taskId, accepted, reason),
    ).rejects.toThrow();
    expect(await store.get(scope, run.id)).toEqual(before);
  });
}

const invalidEvidence: { name: string; alter: (t: TaskState) => void }[] = [
  {
    name: "missing outcome",
    alter: (t) => {
      delete t.outcome;
    },
  },
  {
    name: "missing verdict",
    alter: (t) => {
      delete t.verdict;
    },
  },
  {
    name: "accepted verdict",
    alter: (t) => {
      t.verdict = { accepted: true, feedback: "Old acceptance" };
    },
  },
  {
    name: "wrong specialist",
    alter: (t) => {
      t.role = "developer";
    },
  },
  {
    name: "missing checkpoint",
    alter: (t) => {
      delete t.checkpoint;
    },
  },
  {
    name: "empty observations",
    alter: (t) => {
      t.checkpoint!.calls = [];
    },
  },
  {
    name: "missing tool result",
    alter: (t) => {
      delete t.checkpoint!.calls[1].result;
    },
  },
  {
    name: "no Excel call",
    alter: (t) => {
      t.checkpoint!.calls = t.checkpoint!.calls.filter(
        (c) => c.name === "load_tools",
      );
    },
  },
  {
    name: "completed without prior reevaluation",
    alter: (t) => {
      t.status = "completed";
    },
  },
];
for (const { name, alter } of invalidEvidence) {
  test(`Excel reevaluation rejects ${name}`, async () => {
    const { store, run, engine } = await setup();
    await store.update(scope, run.id, (doc) => alter(doc.tasks[0]));
    const before = await store.get(scope, run.id);
    await expect(
      engine.reevaluateExcel(scope, run.id, taskId, accepted, reason),
    ).rejects.toThrow();
    expect(await store.get(scope, run.id)).toEqual(before);
  });
}

for (const status of ["running", "reviewing"] as const) {
  test(`Excel reevaluation refuses another ${status} task`, async () => {
    const { store, run, engine } = await setup([task("other")]);
    await store.update(scope, run.id, (doc) => {
      doc.tasks[1].status = status;
    });
    const before = await store.get(scope, run.id);
    await expect(
      engine.reevaluateExcel(scope, run.id, taskId, accepted, reason),
    ).rejects.toThrow();
    expect(await store.get(scope, run.id)).toEqual(before);
  });
}

test("Excel reevaluation requires completed dependencies", async () => {
  const { store, run, engine } = await setup([task("prerequisite")]);
  await store.update(scope, run.id, (doc) => {
    doc.tasks[0].dependsOn = ["prerequisite"];
  });
  await expect(
    engine.reevaluateExcel(scope, run.id, taskId, accepted, reason),
  ).rejects.toThrow();
  await store.update(scope, run.id, (doc) => {
    doc.tasks[1].status = "completed";
    doc.tasks[1].outcome = {
      text: "Ready",
      evidence: ["Observed prerequisite"],
      artifacts: [],
    };
    doc.tasks[1].verdict = { accepted: true, feedback: "Ready" };
  });
  const prerequisite = (await store.get(scope, run.id)).tasks[1];
  const result = await engine.reevaluateExcel(
    scope,
    run.id,
    taskId,
    async (t, o, s, context) => {
      expect(context?.completedDependencies).toEqual([
        {
          id: prerequisite.id,
          status: prerequisite.status,
          outcome: prerequisite.outcome,
          verdict: prerequisite.verdict,
        },
      ]);
      return accepted(t, o, s, context);
    },
    reason,
  );
  expect(result.status).toBe("completed");
  expect(result.tasks[1]).toEqual(prerequisite);
});

test("Excel reevaluation rejects a concurrent lease without touching saved evidence", async () => {
  const { store, run, engine } = await setup();
  expect(await store.acquire(scope, run.id, "other-operation")).toBe(true);
  await expect(
    engine.reevaluateExcel(scope, run.id, taskId, accepted, reason),
  ).rejects.toThrow();
  expect(await store.get(scope, run.id)).toEqual(run);
  expect(await store.renew(scope, run.id, "other-operation")).toBe(true);
  await store.release(scope, run.id, "other-operation");
  expect(
    (await engine.reevaluateExcel(scope, run.id, taskId, accepted, reason))
      .status,
  ).toBe("completed");
});

test("an evaluator failure preserves the failed result and releases the lease", async () => {
  const { store, run, engine } = await setup();
  await expect(
    engine.reevaluateExcel(
      scope,
      run.id,
      taskId,
      async () => {
        throw new Error("Synthetic evaluator unavailable");
      },
      reason,
    ),
  ).rejects.toThrow();
  const after = await store.get(scope, run.id);
  expect(after.status).toBe("failed");
  expect(after.tasks[0].status).toBe("failed");
  expect(after.tasks[0].verdict).toEqual(originalVerdict);
  expect(evidence(after.tasks[0])).toEqual(evidence(run.tasks[0]));
  expect(await store.acquire(scope, run.id, "after-error")).toBe(true);
  await store.release(scope, run.id, "after-error");
});

test("cancelled workflows reject Excel reevaluation", async () => {
  const { store, run, engine } = await setup();
  await engine.cancel(scope, run.id);
  const before = await store.get(scope, run.id);
  await expect(
    engine.reevaluateExcel(scope, run.id, taskId, accepted, reason),
  ).rejects.toThrow();
  expect(await store.get(scope, run.id)).toEqual(before);
});

test("cancellation during Excel evaluation cannot resurrect or mutate the workflow", async () => {
  const { store, run, engine } = await setup();
  let entered!: () => void;
  const evaluating = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let finish!: () => void;
  const blocked = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const pending = engine.reevaluateExcel(
    scope,
    run.id,
    taskId,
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
  const after = await store.get(scope, run.id);
  expect(after).toEqual(cancelled);
  expect(after.status).toBe("cancelled");
  expect(evidence(after.tasks[0])).toEqual(evidence(run.tasks[0]));
  expect(await store.acquire(scope, run.id, "after-cancel")).toBe(true);
  await store.release(scope, run.id, "after-cancel");
});

test("the evaluator keeps every observation and applies the preparation allowance only when supplied", async () => {
  const { run } = await setup();
  let calls = 0;
  const evaluator = createEvaluator(
    async (_model, _effort, body) => {
      calls++;
      expect(body.tools).toBeUndefined();
      const input = JSON.parse(String(body.input));
      expect(input.objective).toBe(run.tasks[0].objective);
      expect(input.acceptance).toEqual(run.tasks[0].acceptance);
      expect(input.outcome).toEqual(run.tasks[0].outcome);
      expect(
        input.observedToolResults.map((c: { tool: string }) => c.tool),
      ).toEqual([
        "load_tools",
        "mcp__excel-live__write_range",
        "mcp__excel-live__save_workbook",
      ]);
      expect(input.observedToolResults[1].args).toEqual(
        run.tasks[0].checkpoint!.calls[1].args,
      );
      expect(input.observedToolResults[2].resumedFromApprovalWait).toBe(true);
      if (calls === 1) {
        expect(input.workflowEvidence.preparationAllowance).toBeUndefined();
        expect(String(body.instructions)).not.toContain(
          "operator-authorized preparationAllowance",
        );
      } else {
        expect(input.workflowEvidence.preparationAllowance).toEqual({
          tools: ["load_tools"],
          reason,
        });
        expect(String(body.instructions)).toContain(
          "operator-authorized preparationAllowance",
        );
        expect(String(body.instructions)).toContain(
          "Keep all workbook, range, value, approval, readback and save criteria unchanged",
        );
      }
      return {
        status: "completed",
        output: [
          {
            type: "message",
            content: [
              {
                type: "output_text",
                text: JSON.stringify({ accepted: true, feedback: "Observed" }),
              },
            ],
          },
        ],
      };
    },
    scope.ownerId,
    scope.botId,
  );
  const context = {
    workflowId: run.id,
    stage: "evaluating" as const,
    completedDependencies: [],
  };
  await evaluator(
    run.tasks[0],
    run.tasks[0].outcome!,
    new AbortController().signal,
    context,
  );
  await evaluator(
    run.tasks[0],
    run.tasks[0].outcome!,
    new AbortController().signal,
    {
      ...context,
      preparationAllowance: { tools: ["load_tools"], reason },
    },
  );
  expect(calls).toBe(2);
});
