import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import {
  type ApprovalAction,
  type ApprovalContinuation,
  withApprovalContext,
} from "../src/approvals/types";
import { createAuditStore } from "../src/audit";
import { createCredentialStore, encryptSecret } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import {
  agents,
  credentials,
  mcpServers,
  mcpTools,
  mcpUserCredentials,
  pluginGrants,
  users,
} from "../src/db/schema";
import { createPluginStore } from "../src/plugins/store";
import {
  createPrivateShareCheck,
  PRIVATE_SHARE_TOOL_REF,
} from "../src/proactive/private-share";
import { testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), { max: 6 });
const suffix = randomUUID();
const owner = `share-chain-${suffix}`;
const botId = `share-chain-bot-${suffix}`;
const serverId = "google-drive";
const ref = `${serverId}/create_comment`;
const key = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const credentialIds: string[] = [];
let transportCalls = 0;
let tokenFailure = false;
const approvals = createApprovalStore(database);
const service = createApprovalService(approvals);
const privateShare = createPrivateShareCheck({ approvals });
const plugins = createPluginStore({
  brokerProvider: "composio",
  database,
  auditStore: createAuditStore(database),
  credentials: createCredentialStore(database),
  encryptionKey: key,
  policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
  approvalGate: (candidate) => service.gate(candidate),
  privateShareCheck: privateShare,
  exchangeRefreshToken: async () => {
    if (tokenFailure)
      throw new Error("Synthetic token failure before dispatch.");
    return { accessToken: "synthetic-local-token" };
  },
  callVendor: async () => {
    transportCalls++;
    return {
      text: '{"id":"synthetic-comment"}',
      isError: false,
      truncated: false,
    };
  },
});

beforeAll(async () => {
  await database
    .insert(users)
    .values({
      id: owner,
      email: `${owner}@example.test`,
      name: "Synthetic",
      emailVerified: false,
    });
  await database
    .insert(agents)
    .values({
      id: botId,
      name: botId,
      type: "remote_ag_ui",
      configuration: {},
    });
  await database
    .insert(mcpServers)
    .values({
      id: serverId,
      title: "Synthetic Drive",
      vendor: "Google",
      url: "https://www.googleapis.com/",
      provenance: "first-party",
    });
  await database
    .insert(mcpTools)
    .values({
      serverId,
      name: "create_comment",
      vendorName: "create_comment",
      description: "Synthetic comment",
    });
  const [client] = await database
    .insert(credentials)
    .values({
      kind: "mcp_oauth_client",
      provider: serverId,
      keyId: suffix,
      metadata: {},
      encryptedValue: await encryptSecret(
        key,
        JSON.stringify({ clientId: "synthetic", clientSecret: "synthetic" }),
      ),
    })
    .returning({ id: credentials.id });
  const [token] = await database
    .insert(credentials)
    .values({
      kind: "mcp_user_token",
      provider: serverId,
      keyId: owner,
      metadata: {},
      encryptedValue: await encryptSecret(key, "synthetic-refresh"),
    })
    .returning({ id: credentials.id });
  credentialIds.push(client!.id, token!.id);
  await database
    .update(mcpServers)
    .set({ credentialId: client!.id })
    .where(eq(mcpServers.id, serverId));
  await database
    .insert(mcpUserCredentials)
    .values({
      serverId,
      userId: owner,
      credentialId: token!.id,
      scope: "https://www.googleapis.com/auth/drive",
    });
  await database
    .insert(pluginGrants)
    .values({ kind: "mcp", ref, agentId: botId });
  await approvals.setEnabled(owner, true);
});

afterAll(async () => {
  await database.delete(agents).where(eq(agents.id, botId));
  await database.delete(users).where(eq(users.id, owner));
  await database.delete(mcpServers).where(eq(mcpServers.id, serverId));
  if (credentialIds.length)
    await database
      .delete(credentials)
      .where(inArray(credentials.id, credentialIds));
  await database.$client.close();
});

function context(
  threadId: string,
  args: Record<string, unknown>,
): ApprovalContinuation {
  return {
    threadId,
    runId: randomUUID(),
    toolCallId: randomUUID(),
    toolName: "mcp__google-drive__create_comment",
    args,
    messages: [
      {
        id: randomUUID(),
        role: "user",
        content: "Create this one synthetic comment.",
      },
    ],
    state: {},
    context: [],
    forwardedProps: {},
  };
}
const call = (args: Record<string, unknown>) =>
  plugins.callTool({ ref, args, botId, actorId: owner });
const execute = async (action: ApprovalAction) => {
  if (action.toolRef === PRIVATE_SHARE_TOOL_REF) {
    await service.gate(action);
    return "Permission granted; nothing sent yet.";
  }
  return call(action.args as Record<string, unknown>);
};

async function twoGates() {
  const threadId = randomUUID();
  const args = {
    fileId: `synthetic-${threadId}`,
    location: "paragraph 1",
    quote: "synthetic",
    content: `Synthetic ${threadId}`,
  };
  const initial = context(threadId, args);
  await expect(
    withApprovalContext(initial, () => call(args)),
  ).rejects.toBeInstanceOf(HeadlessToolSuspension);
  const share = (await approvals.list(owner)).find(
    (record) => record.action.threadId === threadId,
  )!;
  expect(share.action.toolRef).toBe(PRIVATE_SHARE_TOOL_REF);
  await approvals.decide(owner, share.id, "allow_once");
  const next = context(threadId, args);
  await service.resume(owner, share.id, {
    validate: (action) =>
      service.validateReentry(action, () => execute(action)),
    execute,
    carriedOutByContinuation: (action) =>
      action.toolRef === PRIVATE_SHARE_TOOL_REF,
    continue: async () => {
      await expect(
        withApprovalContext(next, () => call(args)),
      ).rejects.toBeInstanceOf(HeadlessToolSuspension);
    },
  });
  const finishedShare = await approvals.get(owner, share.id);
  expect(finishedShare.status).toBe("completed");
  expect(finishedShare.consumedAt).toBeNull();
  const write = (await approvals.list(owner)).find(
    (record) =>
      record.action.threadId === threadId && record.action.toolRef === ref,
  )!;
  expect(write.status).toBe("pending");
  return { args, next, share: finishedShare, write };
}

test("two real gates survive share continuation completion; repeated rechecks do not consume and transport sends once", async () => {
  const before = transportCalls;
  const { share, write, next, args } = await twoGates();
  await approvals.decide(owner, write.id, "allow_once");
  for (let i = 0; i < 2; i++) {
    const current = await service.validateReentry(write.action, () =>
      execute(write.action),
    );
    expect(current.actionDigest).toBe(write.action.actionDigest);
    expect((await approvals.get(owner, share.id)).consumedAt).toBeNull();
  }
  expect(transportCalls).toBe(before);
  const dependencies = {
    validate: (action: ApprovalAction) =>
      service.validateReentry(action, () => execute(action)),
    execute,
    continue: async () => {},
  };
  await service.resume(owner, write.id, dependencies);
  expect((await approvals.get(owner, share.id)).consumedAt).not.toBeNull();
  expect((await approvals.get(owner, write.id)).result?.error).toBeUndefined();
  expect(transportCalls).toBe(before + 1);
  await service.resume(owner, write.id, dependencies);
  await expect(withApprovalContext(next, () => call(args))).rejects.toThrow(
    "Not sent again",
  );
  expect(transportCalls).toBe(before + 1);
});

test("credential failure after both gates leaves the private share unspent", async () => {
  const before = transportCalls;
  const { share, write } = await twoGates();
  await approvals.decide(owner, write.id, "allow_once");
  tokenFailure = true;
  try {
    await service.resume(owner, write.id, {
      validate: (action) =>
        service.validateReentry(action, () => execute(action)),
      execute,
      continue: async () => {},
    });
    expect((await approvals.get(owner, write.id)).result?.error).toContain(
      "Synthetic token failure",
    );
    expect((await approvals.get(owner, share.id)).consumedAt).toBeNull();
    expect(transportCalls).toBe(before);
  } finally {
    tokenFailure = false;
  }
});

test("a finished unspent share is consumed atomically once; finished ordinary writes stay closed", async () => {
  const { share, write } = await twoGates();
  const outcomes = await Promise.all(
    Array.from({ length: 6 }, () =>
      approvals.consume(owner, share.id, share.action.actionDigest),
    ),
  );
  expect(outcomes.filter(Boolean)).toHaveLength(1);
  expect((await approvals.get(owner, share.id)).status).toBe("completed");
  await approvals.decide(owner, write.id, "allow_once");
  await approvals.finish(owner, write.id);
  expect(
    await approvals.consume(owner, write.id, write.action.actionDigest),
  ).toBe(false);
});
