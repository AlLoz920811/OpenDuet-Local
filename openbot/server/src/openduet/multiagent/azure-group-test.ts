import { readFile, rename, writeFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import type { HeadlessTool } from "@openbot/toolkit/headless-tools";
import { z } from "zod";
import {
  type AzureCli,
  AzureQueryError,
  azureScope,
  runAzureCli,
} from "./azure";

const configuredGrantSchema = z.strictObject({
  authorized: z.boolean(),
  ownerId: z.string().min(1),
  botId: z.string().min(1),
  threadId: z.string().min(1),
  subscriptionId: z.string().uuid(),
  tenantId: z.string().uuid(),
  name: z.string().regex(/^rg-openduet-test-\d{8}-[a-f0-9]{16}$/),
  location: z.string().regex(/^[a-z][a-z0-9]{1,30}$/),
  nonce: z.string().uuid(),
  authorization: z.string().min(20),
});
const grantSchema = configuredGrantSchema.extend({
  authorized: z.literal(true),
});
type Grant = z.infer<typeof grantSchema>;
const metadata = z.object({
  id: z.string(),
  name: z.string(),
  location: z.string(),
  tags: z.record(z.string(), z.string()).nullish(),
  type: z.string().optional(),
  resourceGroup: z.string().optional(),
});
const snapshotSchema = z.object({
  groups: z.array(metadata),
  resources: z.array(metadata),
});
type Snapshot = z.infer<typeof snapshotSchema>;
const groupSchema = metadata.extend({
  properties: z.object({ provisioningState: z.string() }),
});
const stateSchema = z.object({
  nonce: z.string().uuid(),
  name: z.string(),
  subscriptionId: z.string().uuid(),
  phase: z.enum([
    "prepared",
    "creating",
    "created",
    "deleting",
    "completed",
    "needs_review",
  ]),
  startedAt: z.string(),
  before: snapshotSchema,
  created: groupSchema.optional(),
  events: z.array(z.object({ type: z.string(), at: z.string() })),
  report: z.record(z.string(), z.unknown()).optional(),
});
type State = z.infer<typeof stateSchema>;

/** Read an existing journal even after the one-use mutation grant has been revoked.
 * This capability has no CLI, cleanup, journal write or caller-supplied file path. */
export function createAzureTestEvidenceTool(options: {
  ownerId: string;
  botId: string;
  threadId: string;
  env?: NodeJS.ProcessEnv;
}): HeadlessTool {
  return {
    definition: {
      name: "azure_read_test_evidence",
      description:
        "Read saved evidence of this chat's previous Azure temporary-group test, including initial absence, creation, tags, cleanup and inventory differences. Local read only: never calls Azure, creates resources, cleans up or changes the journal. Works after the mutation authorization is revoked. Requires no workflow ID or path; the server resolves the journal for the authorized owner, bot and chat. Report historical observations, not a new live verification. If evidence is absent or incomplete, report that limitation without executing a test.",
      parameters: z.toJSONSchema(z.strictObject({})),
    },
    execute: async (raw, context) => {
      context.signal.throwIfAborted();
      if (!z.strictObject({}).safeParse(raw).success)
        return { available: false, readOnly: true, code: "invalid_arguments" };
      try {
        const env = options.env ?? process.env;
        const path = env.OPENDUET_AZURE_GROUP_TEST_FILE;
        if (!path || !isAbsolute(path))
          return {
            available: false,
            readOnly: true,
            code: "evidence_not_configured",
          };
        const grant = configuredGrantSchema.parse(
          JSON.parse(await readFile(path, "utf8")),
        );
        if (
          grant.ownerId !== options.ownerId ||
          grant.botId !== options.botId ||
          grant.threadId !== options.threadId
        )
          return { available: false, readOnly: true, code: "scope_denied" };
        azureScope(options.ownerId, grant.subscriptionId, env);
        const state = stateSchema.parse(
          JSON.parse(await readFile(`${path}.state.json`, "utf8")),
        );
        if (
          state.nonce !== grant.nonce ||
          state.name !== grant.name ||
          state.subscriptionId !== grant.subscriptionId
        )
          return {
            available: false,
            readOnly: true,
            code: "journal_scope_mismatch",
          };
        if (!state.report)
          return {
            available: false,
            readOnly: true,
            code: "report_not_ready",
            phase: state.phase,
          };
        const expectedId = `/subscriptions/${grant.subscriptionId}/resourceGroups/${grant.name}`;
        context.signal.throwIfAborted();
        return {
          available: true,
          readOnly: true,
          historical: true,
          phase: state.phase,
          mutationAuthorizationActive: grant.authorized,
          report: {
            ...state.report,
            ...creationEvidence(state, expectedId),
            events: state.events,
          },
        };
      } catch (error) {
        if (context.signal.aborted) throw error;
        // A missing/invalid local journal cannot have caused an Azure mutation.
        return {
          available: false,
          readOnly: true,
          code: "evidence_unavailable",
        };
      }
    },
  };
}

function creationEvidence(state: State, expectedId: string) {
  return {
    preCreationObservation: {
      source: "Azure Resource Manager group list before creation",
      recordedAt: state.startedAt,
      groupIds: state.before.groups.map((group) => group.id),
      targetPresent: state.before.groups.some(
        (group) => group.id.toLowerCase() === expectedId.toLowerCase(),
      ),
    },
    creationObservation: state.created,
  };
}
const running = new Set<string>();
const argsSchema = z.strictObject({});
function safeError(error: unknown) {
  return error instanceof AzureQueryError
    ? { code: error.code, status: error.status }
    : { code: "verification_failed" };
}
function stable(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v).sort(([a], [b]) => a.localeCompare(b)),
        )
      : v,
  );
}
function changes(before: Snapshot, after: Snapshot) {
  const diff = (
    a: z.infer<typeof metadata>[],
    b: z.infer<typeof metadata>[],
  ) => {
    const left = new Map(
      a.map((item) => [item.id.toLowerCase(), stable(item)]),
    );
    const right = new Map(
      b.map((item) => [item.id.toLowerCase(), stable(item)]),
    );
    return {
      added: [...right.keys()].filter((id) => !left.has(id)),
      removed: [...left.keys()].filter((id) => !right.has(id)),
      changed: [...left.keys()].filter(
        (id) => right.has(id) && right.get(id) !== left.get(id),
      ),
    };
  };
  return {
    groups: diff(before.groups, after.groups),
    resources: diff(before.resources, after.resources),
  };
}

/** One explicit local grant, bound to owner + bot + chat. The model supplies no target or command. */
export function createAzureGroupTestTool(options: {
  ownerId: string;
  botId: string;
  threadId: string;
  env?: NodeJS.ProcessEnv;
  cli?: AzureCli;
}): HeadlessTool {
  return {
    definition: {
      name: "azure_test_resource_group",
      description:
        "Run the explicitly authorized disposable EMPTY resource-group test bound to this chat. The server chooses the unique target from a one-use grant, verifies absence, creates and verifies it, then deletes only that owned empty group and verifies absence plus unchanged existing inventory. Cleanup is included even after interruption; never supply an arbitrary name. Completed tests return saved evidence without creating again. This is not general provisioning.",
      parameters: z.toJSONSchema(argsSchema),
    },
    execute: async (raw, context) => {
      argsSchema.parse(raw);
      context.signal.throwIfAborted();
      const env = options.env ?? process.env;
      const path = env.OPENDUET_AZURE_GROUP_TEST_FILE;
      if (!path || !isAbsolute(path))
        throw new Error("No temporary Azure group test is authorized.");
      const grant = grantSchema.parse(JSON.parse(await readFile(path, "utf8")));
      if (
        grant.ownerId !== options.ownerId ||
        grant.botId !== options.botId ||
        grant.threadId !== options.threadId
      )
        throw new Error(
          "The Azure test grant belongs to a different owner, bot or chat.",
        );
      azureScope(options.ownerId, grant.subscriptionId, env);
      if (running.has(path))
        throw new Error("This Azure test is already running.");
      running.add(path);
      try {
        return await executeTest(
          grant,
          `${path}.state.json`,
          options.cli ?? runAzureCli,
          context.signal,
        );
      } finally {
        running.delete(path);
      }
    },
  };
}

async function executeTest(
  grant: Grant,
  path: string,
  cli: AzureCli,
  signal: AbortSignal,
) {
  const sub = ["--subscription", grant.subscriptionId];
  const target = ["--name", grant.name, ...sub];
  const expectedId = `/subscriptions/${grant.subscriptionId}/resourceGroups/${grant.name}`;
  const tags = {
    "managed-by": "OpenDuet",
    "openduet-test": grant.nonce,
    purpose: "disposable-validation",
  };
  const query =
    "{id:id,name:name,location:location,tags:tags,properties:properties}";
  const account = await cli(
    [
      "account",
      "show",
      ...sub,
      "--query",
      "{id:id,name:name,tenantId:tenantId,state:state}",
    ],
    signal,
  );
  if (
    account.id !== grant.subscriptionId ||
    account.tenantId !== grant.tenantId ||
    account.state !== "Enabled"
  )
    throw new Error("Azure identity does not match the authorized test.");
  const exists = async (s: AbortSignal) =>
    z
      .object({ exists: z.boolean() })
      .parse(
        await cli(["group", "exists", ...target, "--query", "{exists:@}"], s),
      ).exists;
  const owned = (raw: unknown) => {
    const group = groupSchema.parse(raw);
    if (
      group.id.toLowerCase() !== expectedId.toLowerCase() ||
      group.name !== grant.name ||
      group.location !== grant.location ||
      Object.entries(tags).some(([key, value]) => group.tags?.[key] !== value)
    )
      throw new Error(
        "Temporary group ownership could not be verified; deletion refused.",
      );
    return group;
  };
  const snapshot = async (s: AbortSignal): Promise<Snapshot> => {
    const groups = await cli(
      [
        "group",
        "list",
        ...sub,
        "--query",
        "{items:[].{id:id,name:name,location:location,tags:tags}}",
      ],
      s,
    );
    const resources = await cli(
      [
        "resource",
        "list",
        ...sub,
        "--query",
        "{items:[].{id:id,name:name,type:type,location:location,resourceGroup:resourceGroup,tags:tags}}",
      ],
      s,
    );
    return snapshotSchema.parse({
      groups: groups.items,
      resources: resources.items,
    });
  };
  let state: State | undefined;
  try {
    state = stateSchema.parse(JSON.parse(await readFile(path, "utf8")));
  } catch (error) {
    if (
      !(
        error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "ENOENT"
      )
    )
      throw error;
  }
  if (
    state &&
    (state.nonce !== grant.nonce ||
      state.name !== grant.name ||
      state.subscriptionId !== grant.subscriptionId)
  )
    throw new Error("Azure test journal does not match its authorization.");
  if (state?.phase === "completed") return { ...state.report, reused: true };
  const resumed = Boolean(state);
  if (!state) {
    if (await exists(signal))
      throw new Error(
        "The proposed group already exists; no mutation is allowed.",
      );
    const before = await snapshot(signal);
    if (
      before.groups.some((g) => g.id.toLowerCase() === expectedId.toLowerCase())
    )
      throw new Error("Target appeared in inventory; test refused.");
    state = {
      nonce: grant.nonce,
      name: grant.name,
      subscriptionId: grant.subscriptionId,
      phase: "prepared",
      startedAt: new Date().toISOString(),
      before,
      events: [],
    };
    await writeFile(path, JSON.stringify(state, null, 2), {
      flag: "wx",
      mode: 0o600,
    });
  }
  const record = state;
  const save = async () => {
    await writeFile(`${path}.tmp`, JSON.stringify(record, null, 2), {
      mode: 0o600,
    });
    await rename(`${path}.tmp`, path);
  };
  const event = (type: string) =>
    record.events.push({ type, at: new Date().toISOString() });
  let failure: ReturnType<typeof safeError> | undefined;
  let cleanupFailure: ReturnType<typeof safeError> | undefined;
  let deletedVerified = false;
  try {
    if (!resumed) {
      signal.throwIfAborted();
      if (await exists(signal))
        throw new Error(
          "Target appeared before creation; no mutation is allowed.",
        );
      record.phase = "creating";
      event("create.requested");
      await save();
      await cli(
        [
          "group",
          "create",
          ...target,
          "--location",
          grant.location,
          "--tags",
          ...Object.entries(tags).map(([k, v]) => `${k}=${v}`),
          "--query",
          query,
        ],
        signal,
      );
      record.created = owned(
        await cli(["group", "show", ...target, "--query", query], signal),
      );
      if (record.created.properties.provisioningState !== "Succeeded")
        throw new Error("Group creation is not confirmed successful.");
      record.phase = "created";
      event("create.verified");
      await save();
    }
  } catch (error) {
    failure = safeError(error);
  }
  // Cleanup is already authorized and must survive cancellation of the model's turn.
  const cleanupSignal = new AbortController().signal;
  try {
    if (record.events.some((e) => e.type === "create.requested")) {
      if (await exists(cleanupSignal)) {
        const group = owned(
          await cli(
            ["group", "show", ...target, "--query", query],
            cleanupSignal,
          ),
        );
        if (
          !record.created &&
          group.properties.provisioningState === "Succeeded"
        ) {
          record.created = group;
          event("create.reconciled");
          await save();
        }
        const inventory = z
          .object({ ids: z.array(z.string()) })
          .parse(
            await cli(
              [
                "resource",
                "list",
                ...sub,
                "--resource-group",
                grant.name,
                "--query",
                "{ids:[].id}",
              ],
              cleanupSignal,
            ),
          );
        if (inventory.ids.length)
          throw new Error("Temporary group is not empty; deletion refused.");
        event("cleanup.ownership_and_empty_verified");
        record.phase = "deleting";
        await save();
        await cli(["group", "delete", ...target, "--yes"], cleanupSignal);
      }
      deletedVerified = !(await exists(cleanupSignal));
      if (deletedVerified) {
        event("delete.absence_verified");
        await save();
      }
    }
  } catch (error) {
    cleanupFailure = safeError(error);
  }
  let difference: ReturnType<typeof changes> | undefined;
  try {
    difference = changes(record.before, await snapshot(cleanupSignal));
  } catch (error) {
    failure ??= safeError(error);
  }
  const originalsUnchanged = Boolean(
    difference &&
      Object.values(difference).every((group) =>
        Object.values(group).every((list) => list.length === 0),
      ),
  );
  const complete = Boolean(
    record.created &&
      deletedVerified &&
      originalsUnchanged &&
      !failure &&
      !cleanupFailure,
  );
  record.report = {
    complete,
    source: "Azure Resource Manager via Azure CLI",
    account,
    name: grant.name,
    location: grant.location,
    resourceGroupId: expectedId,
    createdVerified: Boolean(record.created),
    ...creationEvidence(record, expectedId),
    deletedVerified,
    originalsUnchanged,
    originalGroups: record.before.groups.length,
    originalResources: record.before.resources.length,
    comparedFields:
      "Resource/group IDs, names, types, locations, resource groups and tags; not a full configuration backup.",
    mutationsTargetedOnly: expectedId,
    events: record.events,
    difference,
    failure,
    cleanupFailure,
    resumedCleanupOnly: resumed,
    checkedAt: new Date().toISOString(),
  };
  record.phase = complete ? "completed" : "needs_review";
  await save();
  return record.report;
}
