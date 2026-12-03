import { randomUUID } from "node:crypto";
import { and, desc, eq, isNull, lt, or, sql } from "drizzle-orm";
import type { Database } from "../../db/client";
import { multiAgentResources, multiAgentRuns } from "../../db/schema";
import { type Plan, type Workflow, WorkflowUnavailable } from "./contracts";

export type Scope = { ownerId: string; botId: string; threadId: string };
export interface WorkflowStore {
  create(
    scope: Scope,
    requestKey: string,
    sourceRunId: string,
    plan: Plan,
    sourceToolCallId?: string,
    inspectionTaskId?: string,
    creativeRequest?: Workflow["creativeRequest"],
  ): Promise<Workflow>;
  get(scope: Scope, id: string): Promise<Workflow>;
  update(
    scope: Scope,
    id: string,
    change: (run: Workflow) => void,
    lease?: string,
  ): Promise<Workflow>;
  acquire(scope: Scope, id: string, lease: string): Promise<boolean>;
  release(scope: Scope, id: string, lease: string): Promise<void>;
  renew(scope: Scope, id: string, lease: string): Promise<boolean>;
  acquireComputer(scope: Scope, lease: string): Promise<boolean>;
  releaseComputer(scope: Scope, lease: string): Promise<void>;
}
export function newWorkflow(
  scope: Scope,
  sourceRunId: string,
  plan: Plan,
  sourceToolCallId?: string,
  inspectionTaskId?: string,
  creativeRequest?: Workflow["creativeRequest"],
): Workflow {
  const now = new Date().toISOString();
  return {
    ...scope,
    id: randomUUID(),
    sourceRunId,
    ...(creativeRequest ? {creativeRequest} : {}),
    ...(sourceToolCallId ? { sourceToolCallId } : {}),
    objective: plan.objective,
    status: "pending",
    tasks: plan.tasks.map((task) => ({
      ...task,
      ...(task.role === "visual" && task.id === inspectionTaskId ? { singleBrowserInspection: true as const } : {}),
      status: "pending",
      attempt: 0,
    })),
    events: [],
    createdAt: now,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    updatedAt: now,
  };
}
export function createWorkflowStore(database: Database): WorkflowStore & {
  acquireResource(name: string, lease: string): Promise<boolean>;
  releaseResources(lease: string): Promise<void>;
  byRequestKey(scope: Scope, requestKey: string): Promise<Workflow | undefined>;
  list(ownerId: string): Promise<Workflow[]>;
  forOwner(ownerId: string, id: string): Promise<Workflow | undefined>;
  forToolCall(ownerId: string, toolCallId: string): Promise<Workflow | undefined>;
} {
  async function acquireResource(name: string, lease: string) {
    const rows = await database
      .insert(multiAgentResources)
      .values({ name, lease, leaseUntil: new Date(Date.now() + 90000) })
      .onConflictDoUpdate({
        target: multiAgentResources.name,
        set: { lease, leaseUntil: new Date(Date.now() + 90000) },
        setWhere: or(
          eq(multiAgentResources.lease, lease),
          lt(multiAgentResources.leaseUntil, new Date()),
        ),
      })
      .returning();
    return rows.length === 1;
  }
  async function releaseResources(lease: string) {
    await database
      .delete(multiAgentResources)
      .where(eq(multiAgentResources.lease, lease));
  }
  const where = (scope: Scope, id: string) =>
    and(
      eq(multiAgentRuns.id, id),
      eq(multiAgentRuns.ownerId, scope.ownerId),
      eq(multiAgentRuns.botId, scope.botId),
      eq(multiAgentRuns.threadId, scope.threadId),
    );
  const get: WorkflowStore["get"] = async (scope, id) => {
    const [row] = await database
      .select()
      .from(multiAgentRuns)
      .where(where(scope, id));
    if (!row)
      throw new WorkflowUnavailable("Workflow not found in this conversation.");
    return row.document;
  };
  async function byRequestKey(scope: Scope, requestKey: string) {
    const [row] = await database
      .select({ document: multiAgentRuns.document })
      .from(multiAgentRuns)
      .where(
        and(
          eq(multiAgentRuns.ownerId, scope.ownerId),
          eq(multiAgentRuns.botId, scope.botId),
          eq(multiAgentRuns.threadId, scope.threadId),
          eq(multiAgentRuns.requestKey, requestKey),
        ),
      );
    return row?.document;
  }
  return {
    get,
    byRequestKey,
    async forToolCall(ownerId, toolCallId) {
      const [row] = await database
        .select({ document: multiAgentRuns.document })
        .from(multiAgentRuns)
        .where(and(
          eq(multiAgentRuns.ownerId, ownerId),
          sql`${multiAgentRuns.document}->>'sourceToolCallId' = ${toolCallId}`,
        ))
        .limit(1);
      return row?.document;
    },
    async forOwner(ownerId, id) {
      const [row] = await database
        .select()
        .from(multiAgentRuns)
        .where(
          and(eq(multiAgentRuns.ownerId, ownerId), eq(multiAgentRuns.id, id)),
        );
      return row?.document;
    },
    async list(ownerId) {
      const rows = await database
        .select({ document: multiAgentRuns.document })
        .from(multiAgentRuns)
        .where(eq(multiAgentRuns.ownerId, ownerId))
        .orderBy(desc(multiAgentRuns.updatedAt))
        .limit(50);
      return rows.map((row) => row.document);
    },
    async create(scope, requestKey, sourceRunId, plan, sourceToolCallId, inspectionTaskId, creativeRequest) {
      const run = newWorkflow(scope, sourceRunId, plan, sourceToolCallId, inspectionTaskId, creativeRequest);
      await database
        .insert(multiAgentRuns)
        .values({ id: run.id, ...scope, requestKey, document: run })
        .onConflictDoNothing();
      const saved = await byRequestKey(scope, requestKey);
      if (!saved)
        throw new WorkflowUnavailable("Workflow could not be created.");
      return saved;
    },
    async update(scope, id, change, lease) {
      return database.transaction(async (tx) => {
        const [row] = await tx
          .select()
          .from(multiAgentRuns)
          .where(where(scope, id))
          .for("update");
        if (!row) throw new WorkflowUnavailable("Workflow not found.");
        if (
          lease &&
          (row.lease !== lease ||
            !row.leaseUntil ||
            row.leaseUntil.getTime() <= Date.now())
        )
          throw new WorkflowUnavailable("Workflow lease was lost.");
        const document = structuredClone(row.document);
        // Cancelled runs are immutable, including callbacks that finish after cancellation.
        if (document.status !== "cancelled") change(document);
        document.updatedAt = new Date().toISOString();
        document.events = document.events.slice(-200);
        await tx
          .update(multiAgentRuns)
          .set({ document, updatedAt: new Date() })
          .where(where(scope, id));
        return document;
      });
    },
    async acquire(scope, id, lease) {
      const rows = await database
        .update(multiAgentRuns)
        .set({ lease, leaseUntil: new Date(Date.now() + 90000) })
        .where(
          and(
            where(scope, id),
            or(
              isNull(multiAgentRuns.lease),
              lt(multiAgentRuns.leaseUntil, new Date()),
            ),
          ),
        )
        .returning({ id: multiAgentRuns.id });
      return rows.length === 1;
    },
    async renew(scope, id, lease) {
      const rows = await database
        .update(multiAgentRuns)
        .set({ leaseUntil: new Date(Date.now() + 90000) })
        .where(and(where(scope, id), eq(multiAgentRuns.lease, lease)))
        .returning({ id: multiAgentRuns.id });
      if (rows.length)
        await database
          .update(multiAgentResources)
          .set({ leaseUntil: new Date(Date.now() + 90000) })
          .where(eq(multiAgentResources.lease, lease));
      return rows.length === 1;
    },
    async release(scope, id, lease) {
      await database
        .update(multiAgentRuns)
        .set({ lease: null, leaseUntil: null })
        .where(and(where(scope, id), eq(multiAgentRuns.lease, lease)));
    },
    acquireResource,
    releaseResources,
    acquireComputer: (_scope, lease) =>
      acquireResource("computer:shared", lease),
    releaseComputer: (_scope, lease) => releaseResources(lease),
  };
}
