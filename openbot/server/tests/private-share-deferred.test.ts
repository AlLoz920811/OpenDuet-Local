import { expect, test } from "bun:test";
import type {
  ApprovalRecord,
  ApprovalRule,
  ApprovalStore,
} from "../src/approvals/types";
import { unspentCompletedShare } from "../src/approvals/private-share-permit";
import {
  createPrivateShareCheck,
  PRIVATE_SHARE_TOOL_REF,
  PRIVATE_SHARE_EFFECT,
} from "../src/proactive/private-share";

function fixture() {
  let time = new Date("2026-11-11T00:00:00Z");
  const records: ApprovalRecord[] = [];
  const rules: ApprovalRule[] = [];
  const store: Pick<ApprovalStore, "list" | "rules" | "open" | "consume"> = {
    list: async (owner) =>
      structuredClone(records.filter((r) => r.ownerUserId === owner)),
    rules: async () => structuredClone(rules),
    open: async (action) => {
      const row: ApprovalRecord = {
        id: `r${records.length}`,
        ownerUserId: action.actorId,
        action,
        status: "pending",
        decision: null,
        result: null,
        createdAt: time,
        decidedAt: null,
        consumedAt: null,
        completedAt: null,
      };
      records.push(row);
      return structuredClone(row);
    },
    consume: async (owner, id, digest) => {
      const row = records.find((r) => r.ownerUserId === owner && r.id === id);
      if (
        !row ||
        row.action.actionDigest !== digest ||
        row.consumedAt ||
        (row.status !== "approved" && !unspentCompletedShare(row))
      )
        return false;
      if (
        row.decision === "allow_always" &&
        !rules.some(
          (rule) =>
            !rule.revokedAt &&
            rule.behaviour === "allow" &&
            rule.scope === row.action.scope,
        )
      )
        return false;
      row.consumedAt = time;
      if (row.status !== "completed") row.status = "consumed";
      return true;
    },
  };
  const check = createPrivateShareCheck({ approvals: store, now: () => time });
  const input = {
    ownerUserId: "owner",
    botId: "bot",
    audience: {
      kind: "external" as const,
      id: "synthetic-file",
      recipientUserIds: [],
    },
    content: "Synthetic comment",
    origin: { kind: "unknown" as const },
    deferConsumption: true,
    continuation: {
      threadId: "thread",
      runId: "run",
      toolCallId: "call",
      toolName: "perform_workflow_action",
      args: {
        workflowId: "workflow",
        taskId: "comments",
        callId: "stored-call",
      },
      messages: [],
      state: {},
      context: [],
      forwardedProps: {},
    },
  };
  const allow = async () => {
    await check(input);
    const row = records[0]!;
    row.status = "completed";
    row.decision = "allow_once";
    row.decidedAt = time;
    row.completedAt = time;
    row.result = { content: "Permission granted; not sent." };
    return row;
  };
  return {
    check,
    input,
    records,
    rules,
    allow,
    advance: () => {
      time = new Date(time.getTime() + 31 * 60000);
    },
  };
}

test("deferred share rechecks expiry, digest and status at dispatch without consuming during preparation", async () => {
  for (const changed of ["expiry", "digest", "denied", "spent"] as const) {
    const f = fixture();
    const row = await f.allow();
    const verdict = await f.check(f.input);
    expect(verdict.status).toBe("allowed");
    expect(row.consumedAt).toBeNull();
    if (verdict.status !== "allowed") throw new Error("Expected permit");
    if (changed === "expiry") f.advance();
    if (changed === "digest") row.action.actionDigest = "changed";
    if (changed === "denied") row.status = "denied";
    if (changed === "spent") row.consumedAt = new Date();
    expect(await verdict.consume!()).toBe(false);
  }
});

test("deferred permission allows exactly one dispatch across competing callbacks", async () => {
  const f = fixture();
  await f.allow();
  const a = await f.check(f.input);
  const b = await f.check(f.input);
  if (a.status !== "allowed" || b.status !== "allowed")
    throw new Error("Expected permits");
  expect(
    (await Promise.all([a.consume!(), b.consume!()])).filter(Boolean),
  ).toHaveLength(1);
  expect((await f.check(f.input)).status).toBe("denied");
});

test("private share permission is bound to owner, bot, thread, audience and exact content", async () => {
  const f = fixture();
  await f.allow();
  for (const input of [
    { ...f.input, ownerUserId: "other" },
    { ...f.input, botId: "other" },
    { ...f.input, content: "Changed comment" },
    {
      ...f.input,
      continuation: { ...f.input.continuation, threadId: "other" },
    },
    { ...f.input, audience: { ...f.input.audience, id: "other" } },
  ])
    expect((await f.check(input)).status).toBe("pending");
  expect(f.records[0]!.consumedAt).toBeNull();
});

test("Always rules are checked again at dispatch, with and without a conversation", async () => {
  for (const withConversation of [true, false])
    for (const change of ["revoke", "deny"] as const) {
      const f = fixture();
      const rule: ApprovalRule = {
        id: "rule",
        ownerUserId: "owner",
        botId: "bot",
        toolRef: PRIVATE_SHARE_TOOL_REF,
        effect: PRIVATE_SHARE_EFFECT,
        scope: "external:synthetic-file",
        behaviour: "allow",
        revokedAt: null,
        createdAt: new Date(),
      };
      f.rules.push(rule);
      const verdict = await f.check({
        ...f.input,
        continuation: withConversation ? f.input.continuation : undefined,
      });
      if (verdict.status !== "allowed") throw new Error("Expected permission");
      if (change === "revoke") rule.revokedAt = new Date();
      else rule.behaviour = "deny";
      expect(await verdict.consume!()).toBe(false);
    }
});

test("default private-share callers still consume immediately and cannot reuse an old spent receipt", async () => {
  const f = fixture();
  const row = await f.allow();
  const verdict = await f.check({ ...f.input, deferConsumption: false });
  expect(verdict.status).toBe("allowed");
  expect(row.consumedAt).not.toBeNull();
  expect(verdict).not.toHaveProperty("consume");
  expect((await f.check(f.input)).status).toBe("denied");
});
