import { afterEach, expect, test } from "bun:test";
import {
  mkdtemp,
  readdir,
  readFile,
  rmdir,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AzureCli,
  AzureQueryError,
} from "../src/openduet/multiagent/azure";
import {
  createAzureGroupTestTool,
  createAzureTestEvidenceTool,
} from "../src/openduet/multiagent/azure-group-test";
import { roleAllowsTool } from "../src/openduet/multiagent/runners";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    for (const name of await readdir(dir)) await unlink(join(dir, name));
    await rmdir(dir);
  }
});
const subscription = "11111111-1111-4111-8111-111111111111";
const tenant = "22222222-2222-4222-8222-222222222222";
const nonce = "33333333-3333-4333-8333-333333333333";
const name = "rg-openduet-test-20261111-aaaaaaaaaaaaaaaa";
const id = `/subscriptions/${subscription}/resourceGroups/${name}`;
const existing = {
  id: `/subscriptions/${subscription}/resourceGroups/production`,
  name: "production",
  location: "eastus2",
  tags: { protected: "yes" },
};
const resource = {
  id: `${existing.id}/providers/Microsoft.Storage/storageAccounts/existing`,
  name: "existing",
  location: "eastus2",
  tags: { protected: "yes" },
  type: "Microsoft.Storage/storageAccounts",
  resourceGroup: "production",
};
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "openduet-azure-group-test-"));
  dirs.push(dir);
  const path = join(dir, "grant.json");
  const grant = {
    authorized: true,
    ownerId: "owner",
    botId: "bot",
    threadId: "chat",
    subscriptionId: subscription,
    tenantId: tenant,
    name,
    location: "eastus2",
    nonce,
    authorization:
      "Explicit synthetic authorization to create and delete this empty temporary group.",
  };
  await writeFile(path, JSON.stringify(grant));
  const control = {
    group: null as null | Record<string, unknown>,
    commands: [] as string[][],
    nonempty: false,
    tampered: false,
    failCreate: false,
    failDelete: false,
    changedOriginal: false,
    cancelAfterCreate: false,
  };
  const controller = new AbortController();
  const cli: AzureCli = async (args, signal) => {
    signal.throwIfAborted();
    control.commands.push(args);
    const cmd = args.slice(0, 2).join(" ");
    if (cmd === "account show")
      return {
        id: subscription,
        tenantId: tenant,
        state: "Enabled",
        name: "Synthetic",
      };
    if (cmd === "group exists") return { exists: control.group !== null };
    if (cmd === "group list")
      return {
        items: [
          {
            ...existing,
            tags: control.changedOriginal
              ? { protected: "changed" }
              : existing.tags,
          },
          ...(control.group ? [control.group] : []),
        ],
      };
    if (cmd === "resource list")
      return args.includes("--resource-group")
        ? { ids: control.nonempty ? [`${id}/providers/test/resource`] : [] }
        : { items: [resource] };
    expect(args[args.indexOf("--name") + 1]).toBe(name);
    expect(args[args.indexOf("--subscription") + 1]).toBe(subscription);
    if (cmd === "group create") {
      control.group = {
        id,
        name,
        location: "eastus2",
        tags: {
          "managed-by": "OpenDuet",
          "openduet-test": nonce,
          purpose: "disposable-validation",
        },
        properties: { provisioningState: "Succeeded" },
      };
      if (control.cancelAfterCreate) controller.abort();
      if (control.failCreate) throw new AzureQueryError("connection_failed");
      return control.group;
    }
    if (cmd === "group show")
      return {
        ...control.group,
        tags: control.tampered
          ? { "openduet-test": "foreign" }
          : control.group?.tags,
      };
    if (cmd === "group delete") {
      expect(args).toContain("--yes");
      expect(args).not.toContain("--no-wait");
      expect(args).not.toContain("--force-deletion-types");
      if (control.failDelete) throw new AzureQueryError("connection_failed");
      control.group = null;
      return {};
    }
    throw new Error("Unexpected command");
  };
  const options = {
    ownerId: "owner",
    botId: "bot",
    threadId: "chat",
    env: {
      OPENDUET_AZURE_OWNER_ID: "owner",
      OPENDUET_AZURE_SUBSCRIPTIONS: subscription,
      OPENDUET_AZURE_GROUP_TEST_FILE: path,
    },
    cli,
  };
  const invoke = (raw: object = {}) =>
    createAzureGroupTestTool(options).execute(raw, {
      toolCallId: "synthetic",
      signal: controller.signal,
    });
  return { control, invoke, path, options, grant };
}
test("creates, verifies and removes only the owned empty test group; completed calls do not create twice", async () => {
  const f = await fixture();
  expect(await f.invoke()).toMatchObject({
    complete: true,
    createdVerified: true,
    deletedVerified: true,
    originalsUnchanged: true,
    originalGroups: 1,
    originalResources: 1,
    preCreationObservation: { targetPresent: false, groupIds: [existing.id] },
    creationObservation: { tags: { "openduet-test": nonce } },
  });
  expect(f.control.group).toBeNull();
  expect((await f.invoke()) as object).toMatchObject({
    complete: true,
    reused: true,
  });
  expect(
    f.control.commands.filter((a) => a[0] === "group" && a[1] === "create"),
  ).toHaveLength(1);
  expect(
    f.control.commands.filter((a) => a[0] === "group" && a[1] === "delete"),
  ).toHaveLength(1);
  expect(roleAllowsTool("azure", "azure_test_resource_group")).toBe(true);
  expect(roleAllowsTool("productivity", "azure_test_resource_group")).toBe(
    false,
  );
});
test("owner, chat, disabled grants, arbitrary targets and existing groups are rejected before mutation", async () => {
  const f = await fixture();
  await expect(
    createAzureGroupTestTool({ ...f.options, threadId: "another" }).execute(
      {},
      { toolCallId: "no", signal: new AbortController().signal },
    ),
  ).rejects.toThrow("chat");
  await expect(f.invoke({ name: "production" })).rejects.toThrow();
  expect(f.control.commands).toHaveLength(0);
  await writeFile(f.path, JSON.stringify({ ...f.grant, authorized: false }));
  await expect(f.invoke()).rejects.toThrow();
  await writeFile(f.path, JSON.stringify(f.grant));
  f.control.group = { ...existing, id, name };
  await expect(f.invoke()).rejects.toThrow("already exists");
  expect(
    f.control.commands.some((a) => ["create", "delete"].includes(a[1] ?? "")),
  ).toBe(false);
});
test("foreign ownership and nonempty groups are never deleted", async () => {
  for (const flag of ["tampered", "nonempty"] as const) {
    const f = await fixture();
    f.control[flag] = true;
    expect(await f.invoke()).toMatchObject({
      complete: false,
      deletedVerified: false,
      cleanupFailure: { code: "verification_failed" },
    });
    expect(f.control.commands.some((a) => a[1] === "delete")).toBe(false);
    expect(f.control.group).not.toBeNull();
  }
});
test("a lost creation response is reconciled and cleaned without repeating creation", async () => {
  const f = await fixture();
  f.control.failCreate = true;
  expect(await f.invoke()).toMatchObject({
    complete: false,
    createdVerified: true,
    deletedVerified: true,
    failure: { code: "connection_failed" },
  });
  expect(f.control.commands.filter((a) => a[1] === "create")).toHaveLength(1);
});
test("model cancellation after creation still cleans the owned group", async () => {
  const f = await fixture();
  f.control.cancelAfterCreate = true;
  expect(await f.invoke()).toMatchObject({
    complete: false,
    createdVerified: true,
    deletedVerified: true,
  });
  expect(f.control.group).toBeNull();
});
test("failed deletion remains visible and subsequent recovery is cleanup-only", async () => {
  const f = await fixture();
  f.control.failDelete = true;
  expect(await f.invoke()).toMatchObject({
    complete: false,
    deletedVerified: false,
    cleanupFailure: { code: "connection_failed" },
  });
  const state = JSON.parse(await readFile(`${f.path}.state.json`, "utf8"));
  expect(state.phase).toBe("needs_review");
  f.control.failDelete = false;
  expect(await f.invoke()).toMatchObject({
    complete: true,
    resumedCleanupOnly: true,
  });
  expect(f.control.commands.filter((a) => a[1] === "create")).toHaveLength(1);
});
test("inventory differences prevent an unsupported claim that original resources are unchanged", async () => {
  const f = await fixture();
  const cli = f.options.cli;
  f.options.cli = async (args, signal) => {
    const result = await cli(args, signal);
    if (args[1] === "delete") f.control.changedOriginal = true;
    return result;
  };
  expect(await f.invoke()).toMatchObject({
    complete: false,
    deletedVerified: true,
    originalsUnchanged: false,
  });
});

test("saved evidence stays readable after revocation without CLI calls or journal changes, including legacy reports", async () => {
  const f = await fixture();
  await f.invoke(); // Synthetic CLI only: build a historical journal.
  await writeFile(f.path, JSON.stringify({ ...f.grant, authorized: false }));
  const journal = JSON.parse(await readFile(`${f.path}.state.json`, "utf8"));
  delete journal.report.preCreationObservation;
  delete journal.report.creationObservation;
  await writeFile(`${f.path}.state.json`, JSON.stringify(journal));
  const before = await readFile(`${f.path}.state.json`, "utf8");
  f.control.commands.length = 0;
  const result = await createAzureTestEvidenceTool(f.options).execute(
    {},
    {
      toolCallId: "read-only",
      signal: new AbortController().signal,
    },
  );
  expect(result).toMatchObject({
    available: true,
    readOnly: true,
    historical: true,
    phase: "completed",
    mutationAuthorizationActive: false,
    report: {
      complete: true,
      createdVerified: true,
      deletedVerified: true,
      preCreationObservation: { targetPresent: false, groupIds: [existing.id] },
      creationObservation: { id, tags: { "openduet-test": nonce } },
    },
  });
  expect(f.control.commands).toHaveLength(0);
  expect(await readFile(`${f.path}.state.json`, "utf8")).toBe(before);
  expect(JSON.parse(await readFile(f.path, "utf8")).authorized).toBe(false);
  expect(roleAllowsTool("azure", "azure_read_test_evidence")).toBe(true);
  expect(roleAllowsTool("operator", "azure_read_test_evidence")).toBe(false);
});

test("evidence reader rejects unrelated scopes and never starts a missing test", async () => {
  const f = await fixture();
  const context = { toolCallId: "read", signal: new AbortController().signal };
  expect(
    await createAzureTestEvidenceTool(f.options).execute({}, context),
  ).toMatchObject({
    available: false,
    readOnly: true,
    code: "evidence_unavailable",
  });
  for (const wrong of [
    { ownerId: "other" },
    { botId: "other" },
    { threadId: "other" },
  ])
    expect(
      await createAzureTestEvidenceTool({ ...f.options, ...wrong }).execute(
        {},
        context,
      ),
    ).toMatchObject({ available: false, code: "scope_denied" });
  expect(
    await createAzureTestEvidenceTool(f.options).execute(
      { path: "other.json" },
      context,
    ),
  ).toMatchObject({ available: false, code: "invalid_arguments" });
  expect(f.control.commands).toHaveLength(0);
  expect(
    await readdir(f.path.slice(0, f.path.lastIndexOf("grant.json"))),
  ).toEqual(["grant.json"]);
});

test("reading an incomplete or mismatched journal cannot run cleanup or fabricate completion", async () => {
  const f = await fixture();
  f.control.failDelete = true;
  await f.invoke();
  f.control.commands.length = 0;
  const context = { toolCallId: "read", signal: new AbortController().signal };
  const reader = createAzureTestEvidenceTool(f.options);
  expect(await reader.execute({}, context)).toMatchObject({
    phase: "needs_review",
    report: { complete: false, deletedVerified: false },
  });
  const state = JSON.parse(await readFile(`${f.path}.state.json`, "utf8"));
  state.nonce = tenant;
  await writeFile(`${f.path}.state.json`, JSON.stringify(state));
  expect(await reader.execute({}, context)).toMatchObject({
    available: false,
    code: "journal_scope_mismatch",
  });
  expect(f.control.commands).toHaveLength(0);
  expect(f.control.group).not.toBeNull();
});
